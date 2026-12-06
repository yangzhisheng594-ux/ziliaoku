use tauri::Manager;
#[cfg(target_os = "windows")]
use tauri_plugin_shell::process::CommandChild;

#[cfg(target_os = "windows")]
struct AsrChild(std::sync::Mutex<Option<CommandChild>>);

/// 两个本机引擎的端口：雨课堂连接器 / 本地语音引擎
#[cfg(target_os = "windows")]
const YUKETANG_PORT: u16 = 39742;
#[cfg(target_os = "windows")]
const ASR_PORT: u16 = 39743;

/// Windows 下两个 sidecar 的启动、清场与退出。
///
/// 背景：两个引擎都是 PyInstaller 单文件，运行时是「引导进程 + 真正干活的子进程」两层。
/// 以前只 kill 直接子进程：主程序正常退出时可能留下引导进程，主程序被强制结束/崩溃时两层都留下。
/// 残留的旧引擎一直占着端口，新版本引擎因端口冲突起不来，
/// 结果就是「代码修了，前端却一直在跟上一版的旧进程说话」。
#[cfg(target_os = "windows")]
mod sidecars {
    use std::ffi::c_void;
    use std::io::{Read, Write};
    use std::net::{TcpStream, ToSocketAddrs};
    use std::process::{Command, Stdio};
    use std::time::Duration;
    use tauri_plugin_shell::process::CommandChild;

    /// CREATE_NO_WINDOW：图形程序里调命令行工具不要闪黑框
    const NO_WINDOW: u32 = 0x0800_0000;

    /// 本机回环上连一个没人监听的端口，Windows 要 2 秒多才回「拒绝」，所以只等 250ms：
    /// 有人监听时 1ms 内就连上，等不到就当没人。
    pub fn connect(port: u16) -> Option<TcpStream> {
        let address = format!("127.0.0.1:{port}").to_socket_addrs().ok()?.next()?;
        TcpStream::connect_timeout(&address, Duration::from_millis(250)).ok()
    }

    /// 向本机引擎发一个极小的 HTTP 请求，返回响应正文。连不上返回 None。
    fn http(port: u16, method: &str, path: &str) -> Option<String> {
        let mut stream = connect(port)?;
        stream.set_read_timeout(Some(Duration::from_millis(1500))).ok()?;
        stream.set_write_timeout(Some(Duration::from_millis(800))).ok()?;
        let request = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).ok()?;
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).ok()?;
        let text = String::from_utf8_lossy(&raw).to_string();
        Some(match text.find("\r\n\r\n") {
            Some(index) => text[index + 4..].to_string(),
            None => text,
        })
    }

    /// 从一行 JSON 里取一个整数字段（引擎的状态接口都是扁平的小对象，不值得引入解析库）
    fn json_u32(text: &str, key: &str) -> Option<u32> {
        let start = text.find(&format!("\"{key}\""))? + key.len() + 2;
        let rest = text[start..].trim_start().strip_prefix(':')?.trim_start();
        rest.chars().take_while(char::is_ascii_digit).collect::<String>().parse().ok()
    }

    fn process_alive(pid: u32) -> bool {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn GetExitCodeProcess(handle: *mut c_void, code: *mut u32) -> i32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;
        // SAFETY: 只查询这个进程的退出码，句柄用完即关
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            ok && code == STILL_ACTIVE
        }
    }

    fn hidden(command: &mut Command) -> &mut Command {
        use std::os::windows::process::CommandExt;
        command
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
    }

    /// 连同子进程一起结束（PyInstaller 的引导进程下面还有真正干活的那个）
    fn kill_tree(pid: u32) {
        let mut command = Command::new("taskkill");
        let _ = hidden(&mut command)
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status();
    }

    fn kill_by_name(names: &[&str]) {
        for name in names {
            let mut command = Command::new("taskkill");
            let _ = hidden(&mut command).args(["/F", "/T", "/IM", name]).status();
        }
    }

    /// 启动新引擎之前先清场：端口上如果已经坐着一份引擎，只可能是上一次没退干净的。
    ///
    /// - 带实例号、而且它的主程序还活着：那是另一个正在运行的应用实例的引擎，不动它。
    /// - 带实例号但主程序已经没了：孤儿，按进程号连树结束。
    /// - 不带实例号：更早的版本（没有自退逻辑），按映像名结束。
    fn clear_stale(port: u16, status_path: &str, legacy_names: &[&str]) {
        let Some(body) = http(port, "GET", status_path) else {
            return;
        };
        if !body.contains("\"instance\"") {
            eprintln!("[sidecar] 端口 {port} 上有不带实例号的旧引擎，按映像名结束");
            kill_by_name(legacy_names);
        } else {
            let owner = json_u32(&body, "owner").unwrap_or(0);
            if owner != 0 && process_alive(owner) {
                eprintln!("[sidecar] 端口 {port} 上的引擎属于另一个还在运行的主程序（pid {owner}），保留");
                return;
            }
            if let Some(pid) = json_u32(&body, "pid") {
                eprintln!("[sidecar] 端口 {port} 上的引擎是残留实例（主程序已退出），结束 pid {pid}");
                kill_tree(pid);
            } else {
                kill_by_name(legacy_names);
            }
        }
        // 等端口真正放开，最多 2 秒；没放开也不拦，新引擎会自己报端口冲突
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while connect(port).is_some() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    pub fn instance_id() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.subsec_nanos())
            .unwrap_or(0);
        format!("{}-{}", std::process::id(), nanos)
    }

    pub fn spawn(
        app: &tauri::AppHandle,
        name: &str,
        args: &[&str],
        port: u16,
        status_path: &str,
        legacy_names: &[&str],
        instance: &str,
    ) -> Result<CommandChild, tauri_plugin_shell::Error> {
        use tauri_plugin_shell::ShellExt;
        clear_stale(port, status_path, legacy_names);
        let mut command = app.shell().sidecar(name)?;
        for arg in args {
            command = command.arg(arg.to_string());
        }
        let (mut events, child) = command
            .env("ZILIAOKU_PARENT_PID", std::process::id().to_string())
            .env("ZILIAOKU_INSTANCE", instance)
            .spawn()?;
        // 引擎的输出管道必须有人收，否则写满以后引擎会卡住
        tauri::async_runtime::spawn(async move {
            while events.recv().await.is_some() {}
        });
        Ok(child)
    }

    /// 结束引擎：先连树杀（引导进程 + 干活的子进程），再收掉我们手里那个句柄。
    pub fn stop(child: CommandChild) {
        kill_tree(child.pid());
        let _ = child.kill();
    }
}

#[cfg(target_os = "windows")]
struct ConnectorChild(std::sync::Mutex<Option<CommandChild>>);

/// Windows 桌面版：启动两个本机引擎（清场 → 拉起），失败不拖垮主应用。
/// 放在后台线程里做：清场要探测端口，不该让窗口等。
#[cfg(target_os = "windows")]
fn start_sidecars(app: tauri::AppHandle) {
    let instance = sidecars::instance_id();

    match sidecars::spawn(
        &app,
        "yuketang-connector",
        &["serve"],
        YUKETANG_PORT,
        "/status",
        &["yuketang-connector.exe", "yuketang-connector-x86_64-pc-windows-msvc.exe"],
        &instance,
    ) {
        Ok(child) => { app.manage(ConnectorChild(std::sync::Mutex::new(Some(child)))); }
        Err(error) => eprintln!("[yuketang-connector] 启动失败：{error}"),
    }

    // 本地语音引擎 sidecar：失败不影响主应用（前端会显示「引擎未就绪」）
    match sidecars::spawn(
        &app,
        "asr-connector",
        &[],
        ASR_PORT,
        "/health",
        &["asr-connector.exe", "asr-connector-x86_64-pc-windows-msvc.exe"],
        &instance,
    ) {
        Ok(child) => { app.manage(AsrChild(std::sync::Mutex::new(Some(child)))); }
        Err(error) => eprintln!("[asr-connector] 启动失败：{error}"),
    }
}

#[tauri::command]
fn rain_import_supported() -> bool {
  cfg!(target_os = "windows")
}

/// 引擎到底活着没有：探一次端口，别让前端把「平台支持」当成「能连上」。
#[cfg(target_os = "windows")]
#[tauri::command]
fn rain_connector_alive() -> bool {
  sidecars::connect(YUKETANG_PORT).is_some()
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn rain_connector_alive() -> bool {
  false
}

/// 引擎死了就地重拉一份，不要求用户重启整个应用。
#[cfg(target_os = "windows")]
#[tauri::command]
fn rain_connector_restart(app: tauri::AppHandle) -> Result<bool, String> {
  let state = app.state::<ConnectorChild>();
  let mut slot = state.0.lock().map_err(|_| "引擎状态锁不可用".to_string())?;
  if let Some(child) = slot.take() {
    sidecars::stop(child);
  }
  let instance = sidecars::instance_id();
  match sidecars::spawn(
    &app,
    "yuketang-connector",
    &["serve"],
    YUKETANG_PORT,
    "/status",
    &["yuketang-connector.exe", "yuketang-connector-x86_64-pc-windows-msvc.exe"],
    &instance,
  ) {
    Ok(child) => {
      *slot = Some(child);
      Ok(true)
    }
    Err(error) => {
      eprintln!("[yuketang-connector] 重启失败：{error}");
      Ok(false)
    }
  }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn rain_connector_restart(_app: tauri::AppHandle) -> Result<bool, String> {
  Ok(false)
}

/// 悬浮字幕窗口：录音所有平台共用同一套前端界面，桌面上用一个独立的无边框置顶窗口承载。
///
/// 几个容易踩的点：
/// - 只 show 不重设置顶，会被其他置顶窗口（PPT 放映、播放器）盖住；
/// - 隐藏而不是 close，重建 WebView 要几百毫秒，录音中途重建会丢一段字幕；
/// - 首次显示时自己定位到主屏顶部居中，否则默认坐标可能落在屏幕外。
///
/// 只在桌面存在：安卓的 set_always_on_top / primary_monitor 都没有对应实现，
/// 手机端由原生 SubtitleOverlayService 走 WindowManager，不经过这里。
#[cfg(desktop)]
#[tauri::command]
fn subtitle_window(app: tauri::AppHandle, show: bool) -> Result<bool, String> {
  let window = app
    .get_webview_window("subtitle")
    .ok_or_else(|| "悬浮字幕窗口不存在".to_string())?;
  if show {
    window.set_always_on_top(true).map_err(|error| error.to_string())?;
    if !window.is_visible().unwrap_or(false) {
      // 只在第一次显示时归位，之后用户拖到哪就是哪
      if let Ok(Some(monitor)) = window.primary_monitor() {
        let size = monitor.size();
        let scale = monitor.scale_factor();
        let width = 760.0_f64;
        let x = (size.width as f64 / scale - width) / 2.0;
        let y = 72.0;
        let _ = window.set_position(tauri::LogicalPosition::new(x.max(0.0), y));
      }
    }
    window.show().map_err(|error| error.to_string())?;
  } else {
    window.hide().map_err(|error| error.to_string())?;
  }
  Ok(show)
}

#[cfg(not(desktop))]
#[tauri::command]
fn subtitle_window(_app: tauri::AppHandle, _show: bool) -> Result<bool, String> {
  Ok(false)
}

/// 悬浮字幕窗口是否已经显示：前端刷新时用它恢复开关状态。
#[cfg(desktop)]
#[tauri::command]
fn subtitle_visible(app: tauri::AppHandle) -> bool {
  app.get_webview_window("subtitle")
    .and_then(|window| window.is_visible().ok())
    .unwrap_or(false)
}

#[cfg(not(desktop))]
#[tauri::command]
fn subtitle_visible(_app: tauri::AppHandle) -> bool {
  false
}

/// 把已复制到应用缓存的文件流式移入资料库目录，全程不经过 JS，避免大文件卡死。
#[tauri::command]
fn import_cached_file(app: tauri::AppHandle, id: String, source_path: String) -> Result<String, String> {
  if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
    return Err("invalid document id".to_string())
  }
  let directory = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("documents");
  std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
  let target = directory.join(format!("{id}.bin"));
  std::fs::copy(&source_path, &target).map_err(|e| format!("写入资料库失败：{e}"))?;
  Ok(format!("documents/{id}.bin"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(
      tauri_plugin_sql::Builder::default()
        .add_migrations(
          "sqlite:ziliaoku.db",
          vec![
            tauri_plugin_sql::Migration {
              version: 1,
              description: "create_documents",
              sql: "CREATE TABLE documents (id TEXT PRIMARY KEY, name TEXT NOT NULL, extension TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL UNIQUE, imported_at INTEGER NOT NULL, last_read_at INTEGER, progress REAL NOT NULL DEFAULT 0, course TEXT NOT NULL DEFAULT '', blob_path TEXT NOT NULL, deleted_at INTEGER);",
              kind: tauri_plugin_sql::MigrationKind::Up,
            },
            tauri_plugin_sql::Migration { version: 2, description: "create_shelves", sql: "CREATE TABLE shelves (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 3, description: "create_shelf_documents", sql: "CREATE TABLE shelf_documents (shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, sort_order INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (shelf_id, document_id));", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 4, description: "create_courses", sql: "CREATE TABLE courses (id TEXT PRIMARY KEY, name TEXT NOT NULL, teacher TEXT, semester TEXT, school TEXT, source TEXT);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 5, description: "create_notes", sql: "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', document_id TEXT REFERENCES documents(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 6, description: "create_annotations", sql: "CREATE TABLE annotations (id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL, text_anchor TEXT, content TEXT NOT NULL DEFAULT '', color TEXT, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 7, description: "create_reading_progress", sql: "CREATE TABLE reading_progress (document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, current_page INTEGER NOT NULL DEFAULT 0, percent REAL NOT NULL DEFAULT 0, read_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 8, description: "create_mindmaps", sql: "CREATE TABLE mindmaps (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 9, description: "create_mindmap_nodes", sql: "CREATE TABLE mindmap_nodes (id TEXT PRIMARY KEY, mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE, parent_id TEXT REFERENCES mindmap_nodes(id) ON DELETE CASCADE, content TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, document_id TEXT REFERENCES documents(id) ON DELETE SET NULL, page INTEGER, note TEXT);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 10, description: "create_download_tasks", sql: "CREATE TABLE download_tasks (id TEXT PRIMARY KEY, course_id TEXT REFERENCES courses(id) ON DELETE SET NULL, classroom_id TEXT, file_name TEXT NOT NULL, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 11, description: "add_document_cover_path", sql: "ALTER TABLE documents ADD COLUMN cover_path TEXT;", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 12, description: "add_document_star_and_pin", sql: "ALTER TABLE documents ADD COLUMN starred_at INTEGER; ALTER TABLE documents ADD COLUMN pinned_at INTEGER;", kind: tauri_plugin_sql::MigrationKind::Up },
            // 我的复习：资料侧的复习标记。只加列不建新表——一条资料只有一个状态，单独开表反而多一次 join。
            // 三态用字符串存（read / again / reread），空值表示还没标过。
            tauri_plugin_sql::Migration { version: 13, description: "add_document_review_status", sql: "ALTER TABLE documents ADD COLUMN review_status TEXT; ALTER TABLE documents ADD COLUMN reviewed_at INTEGER;", kind: tauri_plugin_sql::MigrationKind::Up },
          ],
        )
        .build(),
    )
    .invoke_handler(tauri::generate_handler![rain_import_supported, rain_connector_alive, rain_connector_restart, import_cached_file, subtitle_window, subtitle_visible])
    // 悬浮字幕是一个常驻的隐藏窗口，它会让「最后一个窗口关闭才退出」永远等不到。
    // 主窗口一关就是用户要走，直接整体退出，sidecar 由下面的 RunEvent::Exit 收尾。
    .on_window_event(|window, event| {
      if window.label() == "main" {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
          window.app_handle().exit(0);
        }
      }
    })
    .setup(|app| {
      #[cfg(target_os = "windows")]
      {
        let handle = app.handle().clone();
        std::thread::Builder::new()
          .name("sidecars".into())
          .spawn(move || start_sidecars(handle))?;
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("failed to build Tauri application")
    .run(|app_handle: &tauri::AppHandle, event: tauri::RunEvent| {
      #[cfg(target_os = "windows")]
      if matches!(event, tauri::RunEvent::Exit) {
        // 主程序退出：两个引擎连树结束。引擎自己也有看护（主程序没了就自退），这里是正常退出路径。
        if let Some(child) = app_handle.try_state::<ConnectorChild>() {
          if let Ok(mut process) = child.0.lock() {
            if let Some(process) = process.take() {
              sidecars::stop(process);
            }
          }
        }
        // 本地语音引擎随主应用退出
        if let Some(asr) = app_handle.try_state::<AsrChild>() {
          if let Ok(mut process) = asr.0.lock() {
            if let Some(process) = process.take() {
              sidecars::stop(process);
            }
          }
        }
      }
    });
}
