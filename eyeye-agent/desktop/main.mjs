import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  nativeImage,
  session,
  shell,
  systemPreferences,
} from "electron";

const DESKTOP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP_NAME = "EyeEye";
const STARTUP_TIMEOUT_MS = 90_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
// EYEYE_DEV_SERVER=1 时窗口改为加载 Vite dev server（热更新），API 靠 vite proxy 转发到后端。
// 端口需与 frontend/vite.config.ts 的 server.port / proxy target 保持一致。
const DEV_SERVER_URL = process.env.EYEYE_DEV_SERVER === "1" ? "http://127.0.0.1:5178" : null;
const DEV_BACKEND_PORT = 8000;

let backendProcess = null;
let backendLog = null;
let backendPort = null;
let viteProcess = null;
let viteLog = null;
let cameraProcess = null;
let cameraLog = null;
let bootPromise = null;
let mainWindow = null;
let quitting = false;
let shutdownPromise = null;

function findAgentRoot() {
  const candidates = [
    process.env.EYEYE_AGENT_ROOT,
    path.resolve(DESKTOP_ROOT, ".."),
    path.join(app.getPath("home"), "eyeye", "eyeye-agent"),
  ].filter(Boolean);
  const match = candidates.find((candidate) => (
    existsSync(path.join(candidate, "app", "main.py"))
    && existsSync(path.join(candidate, "app", "static", "index.html"))
  ));
  if (!match) {
    throw new Error("找不到 EyeEye Agent 目录。请设置 EYEYE_AGENT_ROOT 后重试。");
  }
  return match;
}

function findPython(agentRoot) {
  const candidates = [
    process.env.EYEYE_PYTHON,
    path.join(agentRoot, ".venv", "bin", "python"),
  ].filter(Boolean);
  const match = candidates.find((candidate) => existsSync(candidate));
  if (!match) {
    throw new Error("找不到 EyeEye 的 Python 环境。请先按 README 完成依赖安装。");
  }
  return match;
}

function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close((error) => {
        if (error) reject(error);
        else if (!port) reject(new Error("无法分配本地端口"));
        else resolve(port);
      });
    });
  });
}

function writeBackendLog(chunk) {
  backendLog?.write(chunk);
}

function startBackend(agentRoot, python, port) {
  const logPath = path.join(app.getPath("logs"), "eyeye-backend.log");
  backendLog = createWriteStream(logPath, { flags: "a" });
  writeBackendLog(`\n[${new Date().toISOString()}] desktop start on port ${port}\n`);

  backendProcess = spawn(
    python,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: agentRoot,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        EYEYE_DESKTOP: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  backendPort = port;
  backendProcess.stdout.on("data", writeBackendLog);
  backendProcess.stderr.on("data", writeBackendLog);
  backendProcess.on("error", (error) => {
    writeBackendLog(`[desktop] backend spawn failed: ${error.message}\n`);
  });
  backendProcess.on("exit", (code, signal) => {
    writeBackendLog(`[desktop] backend exit code=${code} signal=${signal}\n`);
    backendProcess = null;
    backendPort = null;
    if (!quitting) {
      void dialog.showMessageBox({
        type: "error",
        title: "EyeEye 服务已停止",
        message: "本地 Agent 服务意外停止。",
        detail: `请查看日志：${logPath}`,
      }).finally(() => app.quit());
    }
  });
}

function writeCameraLog(chunk) {
  cameraLog?.write(chunk);
}

function startCameraCollector(agentRoot, python) {
  if (process.env.EYEYE_CAMERA_DISABLED === "1" || process.env.EYEYE_CAMERA_SOURCE === "camera_mock") {
    return;
  }
  const logPath = path.join(app.getPath("logs"), "eyeye-camera.log");
  cameraLog = createWriteStream(logPath, { flags: "a" });
  writeCameraLog(`\n[${new Date().toISOString()}] managed camera collector start\n`);
  cameraProcess = spawn(python, ["scripts/track_camera.py"], {
    cwd: agentRoot,
    env: {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      EYEYE_DESKTOP: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  cameraProcess.stdout.on("data", writeCameraLog);
  cameraProcess.stderr.on("data", writeCameraLog);
  cameraProcess.on("error", (error) => {
    writeCameraLog(`[desktop] camera collector spawn failed: ${error.message}\n`);
  });
  cameraProcess.on("exit", (code, signal) => {
    writeCameraLog(`[desktop] camera collector exit code=${code} signal=${signal}\n`);
    cameraProcess = null;
  });
}

async function waitForBackend(port) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  const healthUrl = `http://127.0.0.1:${port}/health`;
  while (Date.now() < deadline) {
    if (!backendProcess) throw new Error("本地 Agent 服务启动失败");
    try {
      const response = await fetch(healthUrl, { cache: "no-store" });
      if (response.ok) return;
    } catch {
      // The process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("本地 Agent 服务启动超时");
}

function writeViteLog(chunk) {
  viteLog?.write(chunk);
}

async function isBackendUp(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { cache: "no-store" });
    return response.ok;
  } catch {
    return false;
  }
}

async function isDevServerUp() {
  try {
    const response = await fetch(DEV_SERVER_URL, { cache: "no-store" });
    return response.ok;
  } catch {
    return false;
  }
}

async function startViteDevServer(agentRoot) {
  // vite 配置了 strictPort，已有实例占着 5178 时直接复用，避免二次启动立刻退出。
  if (await isDevServerUp()) return;
  const logPath = path.join(app.getPath("logs"), "eyeye-vite.log");
  viteLog = createWriteStream(logPath, { flags: "a" });
  writeViteLog(`\n[${new Date().toISOString()}] vite dev server start\n`);
  viteProcess = spawn("bun", ["run", "dev"], {
    cwd: path.join(agentRoot, "frontend"),
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  viteProcess.stdout.on("data", writeViteLog);
  viteProcess.stderr.on("data", writeViteLog);
  viteProcess.on("error", (error) => {
    writeViteLog(`[desktop] vite spawn failed: ${error.message}\n`);
  });
  viteProcess.on("exit", (code, signal) => {
    writeViteLog(`[desktop] vite exit code=${code} signal=${signal}\n`);
    viteProcess = null;
    if (!quitting) {
      void dialog.showMessageBox({
        type: "error",
        title: "EyeEye 前端 dev server 已停止",
        message: "Vite dev server 意外停止。",
        detail: `请查看日志：${logPath}`,
      }).finally(() => app.quit());
    }
  });

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!viteProcess) throw new Error("Vite dev server 启动失败");
    if (await isDevServerUp()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Vite dev server 启动超时");
}

function installApplicationMenu() {
  const template = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "front" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(port) {
  const iconPath = path.join(DESKTOP_ROOT, "assets", "icon.png");
  const icon = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin" && !icon.isEmpty()) app.dock.setIcon(icon);

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 820,
    minHeight: 620,
    show: false,
    title: "EyeEye · 护眼 Agent",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 19 },
    backgroundColor: "#ffffff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: process.env.EYEYE_DEVTOOLS === "1",
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  const pageOrigin = DEV_SERVER_URL ?? `http://127.0.0.1:${port}`;
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(pageOrigin)) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => { mainWindow = null; });
  void mainWindow.loadURL(`${pageOrigin}/?desktop=1`);
}

function signalProcessTree(child, signal) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

function terminateProcessTree(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let forceTimer;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (forceTimer) clearTimeout(forceTimer);
      resolve();
    };
    child.once("exit", finish);
    signalProcessTree(child, "SIGTERM");
    forceTimer = setTimeout(() => {
      signalProcessTree(child, "SIGKILL");
      finish();
    }, SHUTDOWN_TIMEOUT_MS);
  });
}

async function stopRuntime() {
  const collector = cameraProcess;
  const backend = backendProcess;
  const vite = viteProcess;
  await terminateProcessTree(collector);
  await terminateProcessTree(vite);
  await terminateProcessTree(backend);
  cameraProcess = null;
  viteProcess = null;
  backendProcess = null;
  backendPort = null;
  cameraLog?.end();
  cameraLog = null;
  viteLog?.end();
  viteLog = null;
  backendLog?.end();
  backendLog = null;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.setName(APP_NAME);
  app.on("before-quit", (event) => {
    if (shutdownPromise || (!cameraProcess && !backendProcess && !viteProcess)) return;
    event.preventDefault();
    quitting = true;
    shutdownPromise = stopRuntime().finally(() => {
      shutdownPromise = null;
      app.quit();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  app.on("activate", () => {
    if (mainWindow) return;
    if (backendProcess && backendPort) createWindow(backendPort);
    else void ensureBoot();
  });
}

async function boot() {
  try {
    const agentRoot = findAgentRoot();
    const python = findPython(agentRoot);
    const fixedPort = Number.parseInt(process.env.EYEYE_BACKEND_PORT ?? "", 10);
    // dev server 模式下 vite proxy 固定指向 8000，后端必须落在这个端口上。
    const port = Number.isInteger(fixedPort) && fixedPort > 0
      ? fixedPort
      : DEV_SERVER_URL ? DEV_BACKEND_PORT : await allocatePort();
    installApplicationMenu();
    // 只放行本应用页面的摄像头（儿童端"一条手臂"实测等），其余权限一律拒绝。
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
      if (permission !== "media") return callback(false);
      const origin = details?.requestingUrl ?? "";
      const local = origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost");
      const videoOnly = (details?.mediaTypes ?? []).every((type) => type === "video");
      callback(local && videoOnly);
    });
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("camera") !== "granted") {
      // 应用自身的系统相机授权（TCC）与页面权限是两层，缺一不可。
      systemPreferences.askForMediaAccess("camera").catch(() => {});
    }
    // dev server 模式下允许复用外部起好的后端（例如 uvicorn --reload），端口被占也不冲突。
    const reuseBackend = DEV_SERVER_URL && await isBackendUp(port);
    if (!reuseBackend) {
      startBackend(agentRoot, python, port);
      await waitForBackend(port);
    }
    if (DEV_SERVER_URL) await startViteDevServer(agentRoot);
    startCameraCollector(agentRoot, python);
    createWindow(port);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox("EyeEye 无法启动", message);
    app.quit();
  }
}

function ensureBoot() {
  if (!bootPromise) {
    bootPromise = boot().finally(() => { bootPromise = null; });
  }
  return bootPromise;
}

if (hasSingleInstanceLock) void app.whenReady().then(ensureBoot);
