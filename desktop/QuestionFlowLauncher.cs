using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

namespace QuestionFlowLauncher
{
    internal static class Program
    {
        private const int DefaultPort = 4320;
        private static Process _nodeProcess;
        private static NotifyIcon _trayIcon;
        private static string _boardUrl;
        private static string _healthUrl;
        private static bool _startedOwnServer;

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string appDir = AppDomain.CurrentDomain.BaseDirectory;
            string repoRoot = FindRepoRoot(appDir);
            if (repoRoot == null)
            {
                MessageBox.Show(
                    "未找到 QuestionFlow 的运行脚本 (scripts\\standalone-dev.mjs)。\n请将 QuestionFlow.exe 放在项目根目录或 dist\\ 子目录下运行。",
                    "QuestionFlow 启动失败",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            int port = DefaultPort;
            string envPort = Environment.GetEnvironmentVariable("PORT");
            if (!string.IsNullOrEmpty(envPort))
            {
                int parsed;
                if (int.TryParse(envPort, out parsed) && parsed > 0 && parsed < 65536)
                {
                    port = parsed;
                }
            }

            _boardUrl = "http://127.0.0.1:" + port + "/board";
            _healthUrl = "http://127.0.0.1:" + port + "/api/bootstrap";

            if (!IsServerReady(_healthUrl))
            {
                string nodeExe = ResolveNodePath();
                if (nodeExe == null)
                {
                    MessageBox.Show(
                        "未检测到 Node.js (>=20)。请先安装 Node.js 后重试。",
                        "QuestionFlow 缺少运行环境",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning
                    );
                    return;
                }

                string scriptPath = Path.Combine(repoRoot, "scripts", "standalone-dev.mjs");
                var psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + scriptPath + "\"",
                    WorkingDirectory = repoRoot,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                psi.EnvironmentVariables["PORT"] = port.ToString();

                try
                {
                    _nodeProcess = Process.Start(psi);
                    _startedOwnServer = true;
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "启动本地服务失败：" + ex.Message,
                        "QuestionFlow 启动失败",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                bool ready = false;
                for (int i = 0; i < 60; i++)
                {
                    if (_nodeProcess != null && _nodeProcess.HasExited)
                    {
                        break;
                    }
                    if (IsServerReady(_healthUrl))
                    {
                        ready = true;
                        break;
                    }
                    Thread.Sleep(150);
                }

                if (!ready)
                {
                    Cleanup();
                    MessageBox.Show(
                        "本地服务在预期时间内未能就绪，请检查端口 " + port + " 是否被占用。",
                        "QuestionFlow 启动超时",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }
            }

            SetupTray(repoRoot);
            OpenDesktopWindow(_boardUrl);

            Application.ApplicationExit += (s, e) => Cleanup();
            Application.Run();
        }

        private static void SetupTray(string repoRoot)
        {
            var menu = new ContextMenu();
            menu.MenuItems.Add("打开 QuestionFlow 窗口", (s, e) => OpenDesktopWindow(_boardUrl));
            menu.MenuItems.Add("在默认浏览器中打开", (s, e) => OpenDefaultBrowser(_boardUrl));
            menu.MenuItems.Add("-");
            menu.MenuItems.Add("退出 QuestionFlow", (s, e) =>
            {
                if (_trayIcon != null) _trayIcon.Visible = false;
                Cleanup();
                Application.Exit();
            });

            Icon trayIconImg = SystemIcons.Application;
            try
            {
                string icoPath = Path.Combine(repoRoot, "icon.png");
                if (File.Exists(icoPath))
                {
                    using (var bmp = new Bitmap(icoPath))
                    {
                        trayIconImg = Icon.FromHandle(bmp.GetHicon());
                    }
                }
            }
            catch { }

            _trayIcon = new NotifyIcon
            {
                Icon = trayIconImg,
                Text = "QuestionFlow 分支对话画布（运行中）",
                ContextMenu = menu,
                Visible = true
            };
            _trayIcon.DoubleClick += (s, e) => OpenDesktopWindow(_boardUrl);
            _trayIcon.ShowBalloonTip(
                2200,
                "QuestionFlow 已启动",
                "双击托盘图标可随时重新打开画布窗口，右键托盘可完全退出。",
                ToolTipIcon.Info
            );
        }

        private static string FindRepoRoot(string startDir)
        {
            DirectoryInfo dir = new DirectoryInfo(startDir);
            for (int depth = 0; depth < 4 && dir != null; depth++)
            {
                string candidate = Path.Combine(dir.FullName, "scripts", "standalone-dev.mjs");
                if (File.Exists(candidate)) return dir.FullName;
                dir = dir.Parent;
            }
            return null;
        }

        private static string ResolveNodePath()
        {
            try
            {
                var p = Process.Start(new ProcessStartInfo
                {
                    FileName = "where.exe",
                    Arguments = "node",
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    CreateNoWindow = true
                });
                if (p != null)
                {
                    string line = p.StandardOutput.ReadLine();
                    p.WaitForExit(2000);
                    if (!string.IsNullOrEmpty(line) && File.Exists(line.Trim()))
                    {
                        return line.Trim();
                    }
                }
            }
            catch { }

            string[] common = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe")
            };
            foreach (string path in common)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static bool IsServerReady(string url)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 700;
                req.Method = "GET";
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 300;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void OpenDesktopWindow(string url)
        {
            string[] appBrowsers = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string exe in appBrowsers)
            {
                if (File.Exists(exe))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = exe,
                            Arguments = "--app=\"" + url + "\" --window-size=1320,860",
                            UseShellExecute = false
                        });
                        return;
                    }
                    catch { }
                }
            }
            OpenDefaultBrowser(url);
        }

        private static void OpenDefaultBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                });
            }
            catch { }
        }

        private static void Cleanup()
        {
            if (_startedOwnServer && _nodeProcess != null && !_nodeProcess.HasExited)
            {
                try
                {
                    _nodeProcess.Kill();
                    _nodeProcess.WaitForExit(1500);
                }
                catch { }
            }
            _nodeProcess = null;
        }
    }
}
