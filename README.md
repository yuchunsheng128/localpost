# LocalPost

LocalPost 是一个高性能、轻量级的本地 API 测试客户端，支持 HTTP 和 gRPC 协议。它采用 Tauri 2.0 驱动，结合了 Rust 后端的强大性能和 React 前端的流畅体验，旨在为开发者提供一个比 Postman 更快、更简洁的本地调试工具。

## 核心功能

### 1. 协议支持
*   **HTTP/HTTPS**: 全面支持 GET, POST, PUT, DELETE, PATCH 等标准方法。支持 URL 自动补全（缺失协议头时自动添加 `http://`）。
*   **gRPC**: 
    *   支持 Unary 调用，通过 `grpcurl` 实现底层交互。
    *   **动态 Proto 编译**: 支持直接选取 `.proto` 文件，自动解析 Service 和 Method。
    *   **智能导入路径**: 自动处理 proto 文件中的 `import` 依赖。
    *   **流式响应优化**: 支持展示流式返回的全部 chunk，并精确记录每个 chunk 的毫秒级到达时间。相同毫秒内的 chunk 会自动合并显示，保持界面整洁。

### 2. 请求管理
*   **多层级分组**: 支持无限嵌套的 API 集合（Collections），通过递归渲染实现清晰的目录树。
*   **拖拽排序**: 支持通过拖拽在不同分组之间移动 API 请求。
*   **Postman 导入**: 完美兼容 Postman v2.1 格式的 JSON 导出，完整保留文件夹嵌套结构。
*   **环境变量**: 支持多套环境切换，使用 `{{variable}}` 语法在 URL、Header 和 Body 中引用变量。
*   **请求头管理**: Header 支持勾选启用/禁用，方便快速切换测试条件。

### 3. 编辑器体验
*   **代码编辑器**: 
    *   支持 JSON 语法高亮和自动格式化。
    *   **快捷键注释**: 支持 `Command + /` (Mac) 或 `Ctrl + /` (Win) 快速注释/取消注释 JSON 行。
    *   **自动闭合**: 自动补全括号、引号等。
    *   支持 Tab 缩进。
*   **响应预览**: 
    *   带语法高亮的 JSON 查看器。
    *   显示详细的 API 调用时长（Duration）。
    *   一键拷贝响应内容、cURL 命令或 grpcurl 命令。

### 4. 桌面特性
*   **双主题**: 支持深色（Dark）和浅色（Light）模式，完美适配系统主题。
*   **自动保存**: 所有的修改都会实时自动保存到本地，无需担心数据丢失。
*   **请求取消**: 支持对挂起的请求（HTTP 或 gRPC）进行手动取消。
*   **日志系统**: 快捷打开桌面应用日志目录，方便排查底层网络问题。

## 构建方式

项目采用双后端架构，桌面版使用 Tauri (Rust)，Web 版使用 Node.js。

### 环境要求
*   [Node.js](https://nodejs.org/) (推荐 v18+)
*   [Rust](https://www.rust-lang.org/) (最新稳定版)
*   **grpcurl**: gRPC 功能依赖系统安装 `grpcurl` (可通过 `brew install grpcurl` 安装)。

### 1. 安装依赖
```bash
# 安装根目录依赖
npm install

# 安装前端依赖
cd client && npm install
```

### 2. 开发模式
```bash
# 启动桌面开发版 (Tauri)
npx tauri dev

# 或者启动 Web 开发版
npm run dev
```

### 3. 生产构建 (macOS ARM/M系列芯片)
```bash
# 构建 Tauri 桌面应用
npx tauri build --target aarch64-apple-darwin
```
构建产物将存放在 `src-tauri/target/aarch64-apple-darwin/release/bundle/` 目录下。

## 技术栈
*   **Frontend**: React 19, TypeScript, Tailwind CSS 4, Lucide React
*   **Backend (Desktop)**: Rust, Tauri 2.0, Tokio, Reqwest
*   **Protocols**: gRPC (grpcurl), HTTP/2 (h2c)

## 开源协议
MIT
