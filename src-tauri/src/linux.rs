// Linux-only pieces: the native channel to the embedded player, the app menu entry, and autostart.
use crate::link::LinkHub;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::Webview;
use webkit2gtk::{UserContentManagerExt, WebViewExt};

/// WebKitGTK blocks `ws://127.0.0.1` from https pages as mixed content, so guest.js cannot reach the
/// WebSocket hub the way it does on Windows. Give it a script message handler instead. Replies go
/// through `Webview::eval` (see `LinkHub::attach_player`).
pub fn attach_player_channel(wv: &Webview, hub: Arc<LinkHub>) -> tauri::Result<()> {
    let frames = hub.attach_player(wv.clone());
    wv.with_webview(move |platform| {
        let Some(manager) = platform.inner().user_content_manager() else {
            eprintln!("BLOWOUT player channel unavailable: the webview has no content manager");
            return;
        };
        // wry's own handler listens to every channel and would log an error for each of our frames.
        // Third-party pages have no use for Tauri IPC (no capability covers them), so drop it.
        unsafe {
            use gtk::glib::{gobject_ffi, translate::ToGlibPtr};
            let obj: *mut webkit2gtk::ffi::WebKitUserContentManager = manager.to_glib_none().0;
            let signal = gobject_ffi::g_signal_lookup(
                c"script-message-received".as_ptr(),
                webkit2gtk::ffi::webkit_user_content_manager_get_type(),
            );
            gobject_ffi::g_signal_handlers_disconnect_matched(
                obj.cast(),
                gobject_ffi::G_SIGNAL_MATCH_ID,
                signal,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
        }
        manager.connect_script_message_received(Some("blowout"), move |_, msg| {
            if let Some(value) = msg.js_value() {
                let _ = frames.send(value.to_string());
            }
        });
        manager.register_script_message_handler("blowout");
    })
}

/// Create or remove the XDG autostart entry.
pub fn set_open_at_login(config_dir: &Path, on: bool) -> std::io::Result<()> {
    let entry = config_dir.join("autostart").join("io.github.sucaline.blowout.desktop");
    if !on {
        return match std::fs::remove_file(&entry) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    let exe = program()?;
    std::fs::create_dir_all(config_dir.join("autostart"))?;
    std::fs::write(
        &entry,
        format!(
            "[Desktop Entry]\nType=Application\nName=BLOWOUT\nExec={}\nIcon=blowout\nTerminal=false\n",
            quote_exec(&exe.to_string_lossy())
        ),
    )
}

/// What to start to get this app. Inside an AppImage the running binary sits on a temporary mount,
/// so that is the image itself.
fn program() -> std::io::Result<PathBuf> {
    match std::env::var_os("APPIMAGE") {
        Some(image) => Ok(PathBuf::from(image)),
        None => std::env::current_exe(),
    }
}

/// Give an AppImage or a plain binary the menu entry and icon that the deb and rpm install.
/// Desktops also find the window's icon through these. Rewritten when the program has moved.
pub fn register_app(data_dir: &Path) -> std::io::Result<()> {
    let exe = program()?;
    if exe.starts_with("/usr") {
        return Ok(()); // a package did it
    }
    let icons = data_dir.join("icons/hicolor");
    let entry = include_str!("../linux.desktop")
        .replace("{{exec}}", &quote_exec(&exe.to_string_lossy()))
        .replace("{{icon}}", "blowout");
    let files: [(PathBuf, &[u8]); 5] = [
        (icons.join("scalable/apps/blowout.svg"), include_bytes!("../icons/linux/icon.svg")),
        (icons.join("64x64/apps/blowout.png"), include_bytes!("../icons/linux/64x64.png")),
        (icons.join("128x128/apps/blowout.png"), include_bytes!("../icons/linux/128x128.png")),
        (icons.join("256x256/apps/blowout.png"), include_bytes!("../icons/linux/128x128@2x.png")),
        (data_dir.join("applications/blowout.desktop"), entry.as_bytes()),
    ];
    let mut changed = false;
    for (path, content) in files {
        if std::fs::read(&path).is_ok_and(|old| old == content) {
            continue;
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&path, content)?;
        changed = true;
    }
    if changed {
        // Lets file managers offer BLOWOUT for audio files; not every system has the tool
        let _ = std::process::Command::new("update-desktop-database")
            .arg(data_dir.join("applications"))
            .status();
    }
    Ok(())
}

/// Ctrl+Q and Ctrl+W quit. Caught on the window, so they also work while a music site has focus.
pub fn quit_keys(win: &tauri::Window) -> tauri::Result<()> {
    use gtk::{gdk, glib::Propagation, prelude::*};
    let app = tauri::Manager::app_handle(win).clone();
    win.gtk_window()?.connect_key_press_event(move |_, key| {
        let ctrl = key.state() & gtk::accelerator_get_default_mod_mask() == gdk::ModifierType::CONTROL_MASK;
        if ctrl && matches!(key.keyval().to_lower(), gdk::keys::constants::q | gdk::keys::constants::w) {
            app.exit(0);
            return Propagation::Stop;
        }
        Propagation::Proceed
    });
    Ok(())
}

/// Quote one argument for a desktop entry `Exec` key: shell-like quoting, then string escaping.
fn quote_exec(arg: &str) -> String {
    let mut out = String::from("\"");
    for c in arg.chars() {
        match c {
            '\\' => out.push_str(r"\\\\"),
            '"' | '`' | '$' => {
                out.push_str(r"\\");
                out.push(c);
            }
            '%' => out.push_str("%%"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_entry_is_written_and_removed() {
        let dir = std::env::temp_dir().join(format!("blowout-autostart-{}", std::process::id()));
        let entry = dir.join("autostart/io.github.sucaline.blowout.desktop");
        set_open_at_login(&dir, true).unwrap();
        assert!(std::fs::read_to_string(&entry).unwrap().contains("\nExec=\"/"));
        set_open_at_login(&dir, false).unwrap();
        assert!(!entry.exists());
        set_open_at_login(&dir, false).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn app_entry_points_at_this_program() {
        let dir = std::env::temp_dir().join(format!("blowout-entry-{}", std::process::id()));
        register_app(&dir).unwrap();
        let entry = std::fs::read_to_string(dir.join("applications/blowout.desktop")).unwrap();
        assert!(entry.contains("\nExec=\"/") && entry.contains("\" %U\n") && !entry.contains("{{"));
        assert!(dir.join("icons/hicolor/scalable/apps/blowout.svg").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn exec_paths_are_quoted() {
        assert_eq!(quote_exec("/opt/my app/100%"), "\"/opt/my app/100%%\"");
        assert_eq!(quote_exec("/a$b"), r#""/a\\$b""#);
    }
}
