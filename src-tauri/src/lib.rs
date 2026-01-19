use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
struct ProxyRequest {
    method: String,
    url: String,
    headers: HashMap<String, String>,
    data: Option<serde_json::Value>,
}

#[derive(Serialize)]
struct ProxyResponse {
    status: u16,
    statusText: String,
    headers: HashMap<String, String>,
    data: serde_json::Value,
}

#[tauri::command]
async fn proxy_request(req: ProxyRequest) -> Result<ProxyResponse, String> {
    let client = reqwest::Client::new();
    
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

    let response = request_builder.send().await.map_err(|e| e.to_string())?;

    let status = response.status().as_u16();
    let status_text = response.status().canonical_reason().unwrap_or("").to_string();
    
    let mut response_headers = HashMap::new();
    for (key, value) in response.headers() {
        response_headers.insert(key.to_string(), value.to_str().unwrap_or("").to_string());
    }

    // Try to parse as JSON, otherwise return as string/null
    let data = if let Ok(json) = response.json::<serde_json::Value>().await {
        json
    } else {
        serde_json::Value::Null
    };

    Ok(ProxyResponse {
        status,
        statusText: status_text,
        headers: response_headers,
        data,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_log::Builder::default().build())
    .invoke_handler(tauri::generate_handler![proxy_request])
    .setup(|app| {
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
