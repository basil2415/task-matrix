# Task Matrix: setup on a Windows PC

Needs: 64-bit Windows 10 or 11. No installer, no admin rights. Internet is only used for updates.
`node.exe` (the program that runs the app) is already in this folder.

## 1. Copy and unzip
1. Copy `task-matrix-windows.zip` from the USB stick to the PC, for example to `C:\`.
2. Right-click the zip > **Properties** > tick **Unblock** (if shown) > **OK**.
3. Right-click the zip > **Extract All...** > extract to `C:\`.

You should now have `C:\task-matrix` with `start.bat` and `node.exe` in it.
Do not run it from inside the zip or from the USB stick.

## 2. Start it
Double-click **`start.bat`**.

If Windows says "Windows protected your PC": **More info** > **Run anyway**.

Or from PowerShell:

```powershell
cd C:\task-matrix
.\node.exe server\index.js
```

A black window opens. An "ExperimentalWarning" line about SQLite is harmless.

## 3. First sign-in
The first time only, the black window shows:

```
email:    admin@local
password: (random text)
```

**Write the password down now. It is shown only once.**
Open <http://localhost:3000> in Edge or Chrome, sign in, and choose your own password
(8 characters or more).

## 4. Set it up
1. **الإدارات (Departments)** page > add the units (circles, departments, sections).
2. **إدارة المستخدمين (User management)** page > add the users. Each gets a temporary password, shown once.
3. **Tasks** page > **New** to create the first task.

Sample data only: do not enter real company or personal information.

## Sample data (optional)

Double-click `seed.bat` while the app is closed. It adds made-up departments, users, tasks, letters, meetings and plan goals, and prints one password for all the sample accounts (`gm@demo.test` is the general manager). Write the password down.

It only fills an empty system. To start again with fresh sample data, close the app, **rename** the `data` folder to `data-old`, then run `seed.bat`. Renaming keeps your old data.

## Screenshots

Pictures of every screen are in the `screenshots` folder. They arrive with the updates.

## Updates
Every time you double-click `start.bat`, it checks GitHub and downloads only what changed.
Without internet it says "No update" and starts the version you have. Your data stays; a copy of it
is saved as `data\before-update.db` before each update. To update a running app: close the black
window and start it again.

## Stop and start again
- Stop: close the black window (or press `Ctrl+C` in it).
- Start: double-click `start.bat`. The app only works while that window is open.

## Back up and restore
All data is in the `C:\task-matrix\data` folder. Stop the app first, then:

```powershell
# back up
Copy-Item C:\task-matrix\data C:\task-matrix-backup -Recurse

# restore
Remove-Item C:\task-matrix\data -Recurse
Copy-Item C:\task-matrix-backup C:\task-matrix\data -Recurse
```

## Optional: let other devices on the same Wi-Fi use it
```powershell
cd C:\task-matrix
$env:HOST="0.0.0.0"
.\node.exe server\index.js
ipconfig      # run in a second window; note the IPv4 Address
```
On the other device open `http://THAT-ADDRESS:3000`. If Windows Firewall asks, allow
**Private networks**. The connection is not encrypted, so use this only on a network you trust.

## If something goes wrong
| What you see | What to do |
|---|---|
| `EADDRINUSE` | Port 3000 is taken: `$env:PORT="3001"; .\node.exe server\index.js`, then open `http://localhost:3001` |
| The window closes at once | Run it from PowerShell (step 2) to read the error |
| The page does not load | Check the black window is still open |
| `no such built-in module: node:sqlite` | An older Node is being used: run `.\node.exe -v`, it must show v24 |
| Forgot the only admin password | Stop the app and delete the `data` folder. **This erases all data.** |

If you are stuck, send a photo of the black window.
