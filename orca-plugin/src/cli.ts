import { execFile } from 'node:child_process';

function execCli(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          const detail =
            code === 'ENOENT'
              ? `找不到命令 ${command}（请在 PATH 安装 mpt-workflow，或在插件设置里填写 command）`
              : stderr?.trim() || err.message;
          reject(new Error(detail));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

export async function runCliText(
  command: string,
  args: string[],
  timeoutMs = 15000,
): Promise<string> {
  const { stdout } = await execCli(command, args, timeoutMs);
  return stdout.trim();
}

export async function runCliJson<T>(command: string, args: string[], timeoutMs = 8000): Promise<T> {
  const { stdout } = await execCli(command, args, timeoutMs);
  try {
    return JSON.parse(stdout) as T;
  } catch (e) {
    throw new Error(`${command} 输出不是合法 JSON: ${(e as Error).message}`);
  }
}
