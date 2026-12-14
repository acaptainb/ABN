use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

fn target_base_url() -> String {
    std::env::var("ABN_DESKTOP_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:3000".to_string())
        .trim_end_matches('/')
        .to_string()
}

fn navigate_main(app: &tauri::AppHandle, path: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let url_str = format!("{}{}", target_base_url(), path);
        if let Ok(parsed) = url::Url::parse(&url_str) {
            let _ = win.navigate(parsed);
        }
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, _event| {
                    if shortcut.matches(Modifiers::SUPER | Modifiers::SHIFT, Code::KeyK)
                        || shortcut.matches(Modifiers::CONTROL | Modifiers::SHIFT, Code::KeyK)
                    {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.eval("window.dispatchEvent(new Event('abn:cmdk'))");
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            // Load configured ABN server URL immediately if reachable/configured
            if let Some(win) = app.get_webview_window("main") {
                if let Ok(parsed) = url::Url::parse(&target_base_url()) {
                    let _ = win.navigate(parsed);
                }
            }

            // System tray menu
            let show = MenuItem::with_id(app, "show", "Open ABN", true, None::<&str>)?;
            let dispatch = MenuItem::with_id(app, "dispatch", "Dispatch Board", true, None::<&str>)?;
            let map = MenuItem::with_id(app, "map", "Live Fleet Map", true, None::<&str>)?;
            let inbox = MenuItem::with_id(app, "inbox", "AI Inbox", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &dispatch, &map, &inbox, &quit])?;

            TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("ABN Fleet Ledger")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => navigate_main(app, "/"),
                    "dispatch" => navigate_main(app, "/dispatch"),
                    "map" => navigate_main(app, "/map"),
                    "inbox" => navigate_main(app, "/inbox"),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // Global hotkey (Cmd+Shift+K on macOS, Ctrl+Shift+K on Windows/Linux)
            #[cfg(target_os = "macos")]
            let shortcut = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyK);
            #[cfg(not(target_os = "macos"))]
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyK);
            let _ = app.global_shortcut().register(shortcut);

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running ABN desktop shell");
}
