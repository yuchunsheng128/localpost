use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::Manager;
use prost_reflect::DescriptorPool;
use std::path::Path;
use std::sync::Mutex;
use tokio::sync::oneshot;
use std::io::{BufRead, BufReader, Read};
use std::process::Stdio;
use chrono::Local;

struct AppState {
    cancellation_tokens: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRequest {
    id: String,
    method: String,
    url: String,
    headers: HashMap<String, String>,
    data: Option<serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyResponse {
    status: u16,
    status_text: String,
    headers: HashMap<String, String>,
    data: serde_json::Value,
}

#[tauri::command]
async fn proxy_request(
    req: ProxyRequest,
    state: tauri::State<'_, AppState>,
) -> Result<ProxyResponse, String> {
    log::info!("Proxy request: {} {} id={}", req.method, req.url, req.id);
    let (tx, rx) = oneshot::channel();
    {
        let mut tokens = state.cancellation_tokens.lock().unwrap();
        tokens.insert(req.id.clone(), tx);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
    let method = match req.method.to_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "PATCH" => reqwest::Method::PATCH,
        _ => return Err(format!("Unsupported method: {}", req.method)),
    };

    let mut request_builder = client.request(method, &req.url);
    for (key, value) in req.headers {
        request_builder = request_builder.header(key, value);
    }

    if let Some(data) = req.data {
        if !data.is_null() {
            request_builder = request_builder.json(&data);
        }
    }

    let id = req.id.clone();
    let request_future = async move {
        let response = request_builder.send().await.map_err(|e| format!("Network error: {}", e))?;
        let status = response.status().as_u16();
        let status_text = response.status().canonical_reason().unwrap_or("").to_string();
        
        let mut response_headers = HashMap::new();
        for (key, value) in response.headers() {
            response_headers.insert(key.to_string(), value.to_str().unwrap_or("").to_string());
        }

        let data = if let Ok(json) = response.json::<serde_json::Value>().await {
            json
        } else {
            serde_json::Value::Null
        };

        Ok(ProxyResponse {
            status,
            status_text,
            headers: response_headers,
            data,
        })
    };

    let timeout_duration = std::time::Duration::from_secs(30);
    let timeout_future = tokio::time::sleep(timeout_duration);
    
    tokio::select! {
        res = request_future => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            res
        }
        _ = rx => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request cancelled".to_string())
        }
        _ = timeout_future => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request timed out (30s)".to_string())
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrpcRequest {
    id: String,
    url: String,
    service: String,
    method: String,
    proto: String,
    proto_path: Option<String>,
    data: serde_json::Value,
}

fn get_smart_include_paths(proto_path: &Path) -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();
    
    // Get the absolute directory of the chosen file
    let abs_path = if proto_path.is_absolute() {
        proto_path.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(proto_path)
    };

    if let Some(parent) = abs_path.parent() {
        // Add the immediate parent directory
        paths.push(parent.to_path_buf());
        
        // Also add canonicalized parent to handle symlinks (common on macOS)
        if let Ok(canonical) = std::fs::canonicalize(parent) {
            if !paths.contains(&canonical) {
                paths.push(canonical);
            }
        }
    }

    // Add current working directory as fallback
    if let Ok(cwd) = std::env::current_dir() {
        if !paths.contains(&cwd) {
            paths.push(cwd);
        }
    }

    paths
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseProtoRequest {
    proto: String,
    proto_path: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GrpcChunk {
    id: String,
    data: serde_json::Value,
    timestamp: String,
}

#[tauri::command]
async fn grpc_request(
    _app: tauri::AppHandle,
    req: GrpcRequest,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    println!("gRPC request via grpcurl (streaming supported): {} -> {} id={}", req.url, req.method, req.id);
    let (tx, rx) = oneshot::channel();
    {
        let mut tokens = state.cancellation_tokens.lock().unwrap();
        tokens.insert(req.id.clone(), tx);
    }

    let id = req.id.clone();
    let id_for_closure = id.clone();
    let grpc_future = async move {
        // 1. Prepare address (grpcurl expects host:port)
        let addr = req.url.trim_start_matches("http://").trim_start_matches("https://");
        let is_plaintext = !req.url.starts_with("https://");

        // 2. Prepare proto file and include paths
        let (proto_file_path, include_paths, temp_full_path) = if let Some(path_str) = &req.proto_path {
            if path_str.is_empty() {
                return Err("Proto path is empty".to_string());
            }
            let path = Path::new(path_str);
            if !path.exists() {
                return Err(format!("Proto file not found at: {}", path_str));
            }
            let include_paths = get_smart_include_paths(path);
            let file_name = path.file_name().ok_or("Invalid proto file name")?;
            (std::path::PathBuf::from(file_name), include_paths, None)
        } else {
            let temp_dir = std::env::temp_dir();
            let file_name = format!("temp_{}.proto", uuid::Uuid::new_v4());
            let full_path = temp_dir.join(&file_name);
            std::fs::write(&full_path, &req.proto).map_err(|e| format!("Failed to write temp proto: {}", e))?;
            (full_path.clone(), vec![temp_dir], Some(full_path))
        };

        // 3. Find grpcurl executable
        let grpcurl_path = if Path::new("/opt/homebrew/bin/grpcurl").exists() {
            "/opt/homebrew/bin/grpcurl"
        } else if Path::new("/usr/local/bin/grpcurl").exists() {
            "/usr/local/bin/grpcurl"
        } else {
            "grpcurl" // Fallback to PATH
        };

        // 4. Assemble grpcurl command
        let mut cmd = std::process::Command::new(grpcurl_path);
        
        if is_plaintext {
            cmd.arg("-plaintext");
        }

        for path in include_paths {
            cmd.arg("-import-path").arg(path);
        }

        cmd.arg("-proto").arg(proto_file_path);
        let data_str = serde_json::to_string(&req.data).unwrap_or_default();
        cmd.arg("-d").arg(data_str);

        let full_method = format!("{}/{}", req.service, req.method);
        cmd.arg(addr).arg(full_method);

        // Pipe stdout to read line by line for streaming
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        log::info!("Executing grpcurl command for ID: {}", id_for_closure);
        
        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "grpcurl command not found. Please install grpcurl first (e.g., brew install grpcurl)".to_string()
            } else {
                format!("Failed to execute grpcurl: {}", e)
            }
        })?;

        let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
        let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;
        
        let mut chunks: Vec<GrpcChunk> = Vec::new();
        let mut staging_buffer = String::new();
        let reader = BufReader::new(stdout);
        let id_for_event = id_for_closure.clone();

        // Process output line by line
        for line in reader.lines() {
            if let Ok(content) = line {
                if content.trim().is_empty() && staging_buffer.is_empty() { continue; }
                
                staging_buffer.push_str(&content);
                
                // Attempt to parse the accumulated buffer
                if let Ok(json_data) = serde_json::from_str::<serde_json::Value>(&staging_buffer) {
                    let timestamp = Local::now().format("%H:%M:%S%.3f").to_string();
                    
                    if let Some(last) = chunks.last_mut().filter(|l| l.timestamp == timestamp) {
                        // Merge into an array if timestamp matches
                        if let serde_json::Value::Array(ref mut arr) = last.data {
                            arr.push(json_data);
                        } else {
                            let old_data = std::mem::replace(&mut last.data, serde_json::Value::Null);
                            last.data = serde_json::Value::Array(vec![old_data, json_data]);
                        }
                    } else {
                        chunks.push(GrpcChunk {
                            id: id_for_event.clone(),
                            data: json_data,
                            timestamp,
                        });
                    }
                    staging_buffer.clear();
                } else {
                    // Not a complete structure yet, add a newline and wait for more parts
                    staging_buffer.push('\n');
                }
            }
        }

        // Handle any remaining content that wasn't a complete JSON
        if !staging_buffer.trim().is_empty() {
            let timestamp = Local::now().format("%H:%M:%S%.3f").to_string();
            let json_data = serde_json::from_str::<serde_json::Value>(&staging_buffer)
                .unwrap_or_else(|_| serde_json::Value::String(staging_buffer));
            
            chunks.push(GrpcChunk {
                id: id_for_event.clone(),
                data: json_data,
                timestamp,
            });
        }

        let status = child.wait().map_err(|e| format!("Process wait error: {}", e))?;

        if let Some(temp_path) = temp_full_path {
            let _ = std::fs::remove_file(temp_path);
        }

        if !status.success() {
            let mut err_msg = String::new();
            let _ = BufReader::new(stderr).read_to_string(&mut err_msg);
            log::error!("grpcurl failed: {}", err_msg);
            return Err(format!("grpcurl error: {}", err_msg));
        }

        // Return all chunks with timestamps
        Ok(serde_json::to_value(chunks).unwrap_or(serde_json::Value::Null))
    };

    tokio::select! {
        res = grpc_future => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            res
        }
        _ = rx => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request cancelled".to_string())
        }
        _ = tokio::time::sleep(std::time::Duration::from_secs(60)) => {
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request timed out (60s)".to_string())
        }
    }
}

#[tauri::command]
fn cancel_request(id: String, state: tauri::State<'_, AppState>) {
    log::info!("Cancelling request: {}", id);
    let mut tokens = state.cancellation_tokens.lock().unwrap();
    if let Some(tx) = tokens.remove(&id) {
        let _ = tx.send(());
        log::info!("Cancellation signal sent for {}", id);
    } else {
        log::info!("No active request found for {}", id);
    }
}

#[tauri::command]
fn open_logs(app: tauri::AppHandle) -> Result<String, String> {
    log::info!("Command 'open_logs' called");
    let log_dir = app.path().app_log_dir().map_err(|e: tauri::Error| format!("Failed to get log dir: {}", e))?;
    log::info!("Log directory path: {:?}", log_dir);
    
    // Create the directory if it doesn't exist
    if !log_dir.exists() {
        log::info!("Creating log directory...");
        std::fs::create_dir_all(&log_dir).map_err(|e| format!("Failed to create log dir: {}", e))?;
    }

    let log_dir_str = log_dir.to_string_lossy().to_string();

    #[cfg(target_os = "macos")]
    {
        log::info!("Opening directory on macOS: {}", log_dir_str);
        let output = std::process::Command::new("open")
            .arg(&log_dir)
            .output()
            .map_err(|e| format!("Failed to execute 'open': {}", e))?;
        
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            log::error!("'open' command failed: {}", stderr);
            return Err(format!("Failed to open directory (exit {}): {}. Path: {}", output.status, stderr, log_dir_str));
        }
    }
    #[cfg(target_os = "windows")]
    {
        log::info!("Opening directory on Windows: {}", log_dir_str);
        std::process::Command::new("explorer")
            .arg(&log_dir)
            .spawn()
            .map_err(|e| format!("Failed to run 'explorer': {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        log::info!("Opening directory on Linux: {}", log_dir_str);
        std::process::Command::new("xdg-open")
            .arg(&log_dir)
            .spawn()
            .map_err(|e| format!("Failed to run 'xdg-open': {}", e))?;
    }
    Ok(log_dir_str)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProtoService {
    name: String,
    methods: Vec<String>,
}

#[tauri::command]
async fn parse_proto(req: ParseProtoRequest) -> Result<Vec<ProtoService>, String> {
    let mut pool = DescriptorPool::new();
    
    let (proto_file_rel, include_paths, temp_full_path) = if let Some(path_str) = &req.proto_path {
        if path_str.is_empty() {
            return Err("Proto path is empty".to_string());
        }
        let path = Path::new(path_str);
        if !path.exists() {
            return Err(format!("Proto file not found at: {}", path_str));
        }
        
        let file_name = path.file_name().ok_or("Invalid proto file name")?;
        (std::path::PathBuf::from(file_name), get_smart_include_paths(path), None)
    } else {
        let temp_dir = std::env::temp_dir();
        let file_name = format!("temp_{}.proto", uuid::Uuid::new_v4());
        let full_path = temp_dir.join(&file_name);
        std::fs::write(&full_path, &req.proto).map_err(|e| format!("Failed to write temp proto: {}", e))?;
        (std::path::PathBuf::from(file_name), vec![temp_dir], Some(full_path))
    };
    
    log::info!("Parsing proto {:?} with smart includes {:?}", proto_file_rel, include_paths);
    let proto_file_rel_clone = proto_file_rel.clone();
    let include_paths_clone = include_paths.clone();
    
    let file_descriptor_set = tokio::task::spawn_blocking(move || {
        protox::compile([&proto_file_rel_clone], &include_paths_clone)
    }).await.map_err(|e| format!("Join error: {}", e))?
      .map_err(|e| {
            log::error!("Protox compilation failed during parsing: {}. Searched in: {:?}", e, include_paths);
            format!("Failed to compile proto: {}. Search paths: {:?}", e, include_paths)
        })?;
    
    if let Some(full_path) = temp_full_path {
        let _ = std::fs::remove_file(full_path);
    }
    
    pool.add_file_descriptor_set(file_descriptor_set)
        .map_err(|e| format!("Failed to add descriptor set: {}", e))?;

    let services = pool.services()
        .map(|s| ProtoService {
            name: s.full_name().to_string(),
            methods: s.methods().map(|m| m.name().to_string()).collect(),
        })
        .collect();

    Ok(services)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(
      tauri_plugin_log::Builder::default()
        .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout))
        .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stderr))
        .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview))
        .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None }))
        .build()
    )
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .manage(AppState {
      cancellation_tokens: Mutex::new(HashMap::new()),
    })
    .invoke_handler(tauri::generate_handler![proxy_request, grpc_request, parse_proto, cancel_request, open_logs])
    .setup(|_app| {
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
