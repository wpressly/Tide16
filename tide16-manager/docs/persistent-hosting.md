# Running this permanently in the background

The quick-start `python3 -m http.server` command in the main README works, but it
stops the moment you close the terminal window. This doc covers making it a real
background service that starts on boot and survives crashes — on macOS via
`launchd`, and briefly on a Raspberry Pi via `systemd`.

## macOS (launchd)

1. **Put the folder somewhere *not* inside Desktop, Documents, or Downloads.**

   This is the one gotcha that will cost you an hour if you don't know about it
   up front: macOS's TCC (Transparency, Consent, and Control) sandboxing treats
   Desktop/Documents/Downloads as protected locations. A `launchd`-managed
   background process — even running as your own user — can be silently denied
   read access to files in those folders, even though an interactive `python3`
   run from Terminal works fine in the exact same folder. The symptom is
   confusing: the process starts, appears in `launchctl list`, and even binds
   the port successfully, but every request 404s or the process crash-loops
   with a `PermissionError` in the log.

   Avoid it entirely by putting the folder directly in your home directory:
   ```
   mv ~/Desktop/tide16-remote ~/tide16-remote
   ```

2. **Create the launchd job.**

   ```
   nano ~/Library/LaunchAgents/com.tide16.remote.plist
   ```

   Paste in (replace `YOUR_USERNAME` — find it with `whoami` — and adjust the
   path if you didn't use `~/tide16-remote`):

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
       <key>Label</key>
       <string>com.tide16.remote</string>
       <key>ProgramArguments</key>
       <array>
           <string>/usr/bin/python3</string>
           <string>-m</string>
           <string>http.server</string>
           <string>8080</string>
           <string>--directory</string>
           <string>/Users/YOUR_USERNAME/tide16-remote</string>
       </array>
       <key>RunAtLoad</key>
       <true/>
       <key>KeepAlive</key>
       <true/>
       <key>StandardOutPath</key>
       <string>/tmp/tide16-remote.log</string>
       <key>StandardErrorPath</key>
       <string>/tmp/tide16-remote-error.log</string>
   </dict>
   </plist>
   ```

   Note the explicit `--directory` flag rather than relying on the job's working
   directory — this sidesteps a separate, unrelated `PermissionError` some users
   hit from Python's `http.server` calling `os.getcwd()` under `launchd` even
   outside the protected folders. Being explicit costs nothing and avoids it
   entirely.

   Save (`Ctrl+O`, `Enter`, `Ctrl+X`).

3. **Load it.**
   ```
   launchctl load ~/Library/LaunchAgents/com.tide16.remote.plist
   ```

4. **Verify.**
   ```
   curl http://localhost:8080/index.html
   ```
   You should get back the page's HTML. If instead you get a 404 or a
   connection refused, check `/tmp/tide16-remote-error.log` — a `PermissionError`
   mentioning `getcwd` or a bare 404 with no error at all both point back to
   step 1 (folder location).

   Also sanity-check what's actually running:
   ```
   ps aux | grep http.server
   ls -la ~/tide16-remote
   ```
   Confirm the `--directory` argument matches where your files actually are,
   and that the files aren't showing `-rw-------` permissions you can't explain
   (they shouldn't be, once you're out of a protected folder — this was the
   direct symptom of the issue in step 1).

5. **Check it's registered and healthy:**
   ```
   launchctl list | grep tide16
   ```
   A line like `39171   0   com.tide16.remote` means it's running (PID 39171)
   with a clean exit status (`0`). You can now close Terminal — this is a real
   background service, not tied to your terminal session. It'll relaunch
   automatically on every boot and restart itself if it ever crashes.

## Raspberry Pi / Linux (systemd)

If you're hosting this on a Pi instead (e.g. the same one you might use for a
Home Assistant bridge), a `systemd` unit is the equivalent:

```
sudo nano /etc/systemd/system/tide16-remote.service
```

```ini
[Unit]
Description=Tide16 Remote
After=network.target

[Service]
ExecStart=/usr/bin/python3 -m http.server 8080 --directory /home/pi/tide16-remote
Restart=always
User=pi

[Install]
WantedBy=multi-user.target
```

```
sudo systemctl daemon-reload
sudo systemctl enable --now tide16-remote
sudo systemctl status tide16-remote
```

Linux doesn't have the same protected-folder behavior as macOS, so you can put
the folder wherever's convenient.

## iPad / iPhone (WorldWideWeb by The Iconfactory)

If you'd rather not use a Mac, Pi, or any command line at all, [WorldWideWeb](https://apps.apple.com/app/worldwideweb/id1479025241)
by The Iconfactory is a free/paid app for iPad and iPhone that turns a folder
on the device into a local web server with a simple point-and-click interface
— no Terminal, no `launchd`, no permissions to fight. Community member HkoF
reported using this successfully for the Tide16 Remote app:

1. Install WorldWideWeb from the App Store.
2. Copy the six app files into a folder on your iPad/iPhone (e.g. via the
   Files app).
3. Open WorldWideWeb, select that folder, and start the server.
4. The app shows you the local URL to open on your phone or any other device
   on the same network.

The trade-off versus a Mac/Pi setup: the iPad/iPhone and the WorldWideWeb app
need to stay on and the app needs to stay running (or backgrounded, depending
on iOS's app-suspension behavior) for the server to keep serving — it's less
"set it up once and forget forever" than the `launchd`/`systemd` approaches
above, more "keep this device around and the app active." For some setups
that's a perfectly reasonable trade for the simplicity.
