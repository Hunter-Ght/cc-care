use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacResult {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

fn resolve_runtime(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    if let (Ok(node), Ok(entry)) = (std::env::var("CAC_DEV_NODE"), std::env::var("CAC_DEV_ENTRY")) {
        return Ok((PathBuf::from(node), PathBuf::from(entry)));
    }
    let res_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("无法定位资源目录: {e}"))?;
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let node = res_dir.join("resources").join(node_name);
    let entry = res_dir
        .join("resources")
        .join("core")
        .join("bin")
        .join("cac.cjs");
    if node.exists() && entry.exists() {
        return Ok((node, entry));
    }
    // Fallback when resources are unpacked directly into resource_dir.
    let alt_node = res_dir.join(node_name);
    let alt_entry = res_dir.join("core").join("bin").join("cac.cjs");
    if alt_node.exists() && alt_entry.exists() {
        return Ok((alt_node, alt_entry));
    }
    // Dev fallback relative to repository root.
    let dev_entry = PathBuf::from("../bin/cac.cjs");
    if dev_entry.exists() {
        return Ok((PathBuf::from(node_name), dev_entry));
    }
    Err("找不到内置核心程序（node / core/bin/cac.cjs），请重新安装 CC Care".to_string())
}

#[tauri::command]
async fn run_cac(
    app: AppHandle,
    args: Vec<String>,
    stdin_text: Option<String>,
) -> Result<CacResult, String> {
    let (node, entry) = resolve_runtime(&app)?;
    let res_dir = app.path().resource_dir().ok();

    // Desktop operations go to bin/desktop.cjs (the same entry the Mac App
    // uses); everything else to the cac command line.
    let (entry, args) = if args.first().map(|a| a == "desktop").unwrap_or(false) {
        (entry.with_file_name("desktop.cjs"), args[1..].to_vec())
    } else {
        (entry, args)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&node);
        cmd.arg(&entry)
            .args(&args)
            .stdin(if stdin_text.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_remove("NODE_OPTIONS")
            .env_remove("BUN_OPTIONS")
            .env("CAC_EDITION", "open");

        if let Some(dir) = res_dir {
            let helper = dir.join("resources").join("core").join("runtime").join("native").join("cccare-win-helper.exe");
            if helper.exists() {
                cmd.env("CAC_WIN_HELPER", helper);
            }
            let wfp = dir.join("resources").join("core").join("runtime").join("native").join("cccare-wfp-service.exe");
            if wfp.exists() {
                cmd.env("CAC_WFP_SERVICE_BIN", wfp);
            }
        }

        #[cfg(windows)]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动核心进程失败: {e}"))?;

        if let Some(payload) = stdin_text {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(payload.as_bytes());
            }
        }

        let output = child
            .wait_with_output()
            .map_err(|e| format!("等待核心进程失败: {e}"))?;

        let code = output.status.code().unwrap_or(-1);
        Ok(CacResult {
            ok: output.status.success(),
            exit_code: code,
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        })
    })
    .await
    .map_err(|e| format!("后台任务异常: {e}"))?
}

#[tauri::command]
fn app_info() -> serde_json::Value {
    let exe = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "edition": "open",
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "executable": exe
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![run_cac, app_info])
        .run(tauri::generate_context!())
        .expect("error while running CC Care Windows");
}
