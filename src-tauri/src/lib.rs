use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::Manager;
use prost_reflect::{DescriptorPool, DynamicMessage, MethodDescriptor};
use prost_reflect::prost::Message;
use tonic::codec::{Codec, Decoder, Encoder};
use tonic::Request;
use http::uri::PathAndQuery;
use std::path::Path;
use std::sync::Mutex;
use tokio::sync::oneshot;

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
    
    // 1. Get absolute path
    let abs_path = if proto_path.is_absolute() {
        proto_path.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(proto_path)
    };

    // 2. Try to get canonical path (resolves symlinks like /Users -> /var/users)
    let canonical_path = std::fs::canonicalize(&abs_path).ok();
    
    let add_parents = |start_path: &Path, paths: &mut Vec<std::path::PathBuf>| {
        if let Some(parent) = start_path.parent() {
            let mut current = parent.to_path_buf();
            for _ in 0..5 {
                paths.push(current.clone());
                if let Some(next) = current.parent() {
                    current = next.to_path_buf();
                } else {
                    break;
                }
            }
        }
    };

    // Add parents of both raw and canonical paths
    add_parents(&abs_path, &mut paths);
    if let Some(cp) = &canonical_path {
        add_parents(cp, &mut paths);
    }

    // 3. Add current working directory as fallback
    if let Ok(cwd) = std::env::current_dir() {
        paths.push(cwd);
    }

    // Deduplicate while preserving order
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| !p.as_os_str().is_empty() && seen.insert(p.clone()));
    
    paths
}

#[tauri::command]
async fn grpc_request(
    req: GrpcRequest,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    println!("gRPC request: {} -> {} id={}", req.url, req.method, req.id);
    let (tx, rx) = oneshot::channel();
    {
        let mut tokens = state.cancellation_tokens.lock().unwrap();
        tokens.insert(req.id.clone(), tx);
    }

    let id = req.id.clone();
    let id_for_future = id.clone();
    let grpc_future = async move {
        log::info!("Starting gRPC setup for {}", id_for_future);
        let mut pool = DescriptorPool::new();
        
        let (proto_file_rel, include_paths, temp_full_path) = if let Some(path_str) = &req.proto_path {
            let path = Path::new(path_str);
            if !path.exists() {
                return Err(format!("Proto file not found at: {}", path_str));
            }
            
            // List files for debugging
            if let Some(parent) = path.parent() {
                if let Ok(entries) = std::fs::read_dir(parent) {
                    let files: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
                    log::info!("Files in parent dir {:?}: {:?}", parent, files);
                }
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

        log::info!("Compiling proto {:?} for {} with smart includes {:?}", proto_file_rel, id_for_future, include_paths);
        let file_descriptor_set = protox::compile([&proto_file_rel], &include_paths)
            .map_err(|e| {
                log::error!("Protox compilation failed: {}. Searched in: {:?}", e, include_paths);
                format!("Failed to compile proto: {}. Search paths: {:?}", e, include_paths)
            })?;
        
        if let Some(full_path) = temp_full_path {
            let _ = std::fs::remove_file(full_path);
        }
        
        pool.add_file_descriptor_set(file_descriptor_set)
            .map_err(|e| format!("Failed to add descriptor set: {}", e))?;

        let full_method_name = format!("{}.{}", req.service, req.method);
        let method = pool.services()
            .find_map(|s| s.methods().find(|m| m.full_name() == full_method_name))
            .ok_or_else(|| format!("Method not found: {}", full_method_name))?;

        let input_message = DynamicMessage::deserialize(method.input(), &req.data)
            .map_err(|e| format!("Failed to deserialize JSON to message: {}", e))?;

        log::info!("Connecting to gRPC endpoint: {}", req.url);
        let mut endpoint = tonic::transport::Endpoint::from_shared(req.url.clone())
            .map_err(|e| format!("Invalid URL: {}", e))?;

        if req.url.starts_with("https") {
            endpoint = endpoint.tls_config(tonic::transport::ClientTlsConfig::new())
                .map_err(|e| format!("TLS configuration failed: {}", e))?;
        }

        endpoint = endpoint
            .user_agent("LocalPostman/1.0")
            .expect("Failed to set user agent")
            .tcp_nodelay(true)
            .timeout(std::time::Duration::from_secs(30))
            .connect_timeout(std::time::Duration::from_secs(5));

        let conn = endpoint.connect().await.map_err(|e| format!("Connection failed to {}: {}", req.url, e))?;
        log::info!("Connected to gRPC endpoint for {}", id_for_future);

        let mut grpc = tonic::client::Grpc::new(conn);
        let path = format!("/{}/{}", req.service, req.method)
            .parse::<PathAndQuery>()
            .map_err(|e| format!("Invalid gRPC path: {}", e))?;

        let codec = DynamicCodec { method: method.clone() };
        log::info!("Sending gRPC unary request for {}", id_for_future);
        let response = grpc.unary(Request::new(input_message), path, codec)
            .await
            .map_err(|e| format!("gRPC request failed: {}", e))?;

        log::info!("Received gRPC response for {}", id_for_future);
        let output_message = response.into_inner();
        let output_json = serde_json::to_value(output_message)
            .map_err(|e| format!("Failed to serialize response to JSON: {}", e))?;

        Ok(output_json)
    };

    tokio::select! {
        res = grpc_future => {
            log::info!("gRPC request completed for {}", id);
            state.cancellation_tokens.lock().unwrap().remove(&id);
            res
        }
        _ = rx => {
            log::info!("gRPC request cancelled for {}", id);
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request cancelled".to_string())
        }
        _ = tokio::time::sleep(std::time::Duration::from_secs(60)) => {
            log::info!("gRPC request timed out for {}", id);
            state.cancellation_tokens.lock().unwrap().remove(&id);
            Err("Request timed out".to_string())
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
    let log_dir = app.path().app_log_dir().map_err(|e: tauri::Error| e.to_string())?;
    log::info!("Log directory path: {:?}", log_dir);
    
    // Create the directory if it doesn't exist
    if !log_dir.exists() {
        log::info!("Creating log directory...");
        std::fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
    }

    let log_dir_str = log_dir.to_string_lossy().to_string();

    #[cfg(target_os = "macos")]
    {
        log::info!("Opening directory on macOS: {}", log_dir_str);
        let status = std::process::Command::new("/usr/bin/open")
            .arg(&log_dir)
            .status()
            .map_err(|e| format!("Failed to run 'open': {}", e))?;
        
        if !status.success() {
            return Err(format!("'open' command exited with status: {}", status));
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
async fn parse_proto(
    proto: String, 
    proto_path: Option<String>
) -> Result<Vec<ProtoService>, String> {
    let mut pool = DescriptorPool::new();
    
    let (proto_file_rel, include_paths, temp_full_path) = if let Some(path_str) = &proto_path {
        let path = Path::new(path_str);
        if !path.exists() {
            return Err(format!("Proto file not found at: {}", path_str));
        }
        
        // List files for debugging
        if let Some(parent) = path.parent() {
            if let Ok(entries) = std::fs::read_dir(parent) {
                let files: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
                log::info!("Files in parent dir {:?}: {:?}", parent, files);
            }
        }

        let file_name = path.file_name().ok_or("Invalid proto file name")?;
        (std::path::PathBuf::from(file_name), get_smart_include_paths(path), None)
    } else {
        let temp_dir = std::env::temp_dir();
        let file_name = format!("temp_{}.proto", uuid::Uuid::new_v4());
        let full_path = temp_dir.join(&file_name);
        std::fs::write(&full_path, &proto).map_err(|e| format!("Failed to write temp proto: {}", e))?;
        (std::path::PathBuf::from(file_name), vec![temp_dir], Some(full_path))
    };
    
    log::info!("Parsing proto {:?} with smart includes {:?}", proto_file_rel, include_paths);
    let file_descriptor_set = protox::compile([&proto_file_rel], &include_paths)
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

struct DynamicCodec {
    method: MethodDescriptor,
}

impl Codec for DynamicCodec {
    type Encode = DynamicMessage;
    type Decode = DynamicMessage;
    type Encoder = DynamicEncoder;
    type Decoder = DynamicDecoder;

    fn encoder(&mut self) -> Self::Encoder {
        DynamicEncoder
    }

    fn decoder(&mut self) -> Self::Decoder {
        DynamicDecoder {
            message_descriptor: self.method.output(),
        }
    }
}

struct DynamicEncoder;

impl Encoder for DynamicEncoder {
    type Item = DynamicMessage;
    type Error = tonic::Status;

    fn encode(&mut self, item: Self::Item, dst: &mut tonic::codec::EncodeBuf<'_>) -> Result<(), Self::Error> {
        item.encode(dst).map_err(|e: prost_reflect::prost::EncodeError| tonic::Status::internal(e.to_string()))
    }
}

struct DynamicDecoder {
    message_descriptor: prost_reflect::MessageDescriptor,
}

impl Decoder for DynamicDecoder {
    type Item = DynamicMessage;
    type Error = tonic::Status;

    fn decode(&mut self, src: &mut tonic::codec::DecodeBuf<'_>) -> Result<Option<Self::Item>, Self::Error> {
        let message = DynamicMessage::decode(self.message_descriptor.clone(), src)
            .map_err(|e| tonic::Status::internal(e.to_string()))?;
        Ok(Some(message))
    }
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
