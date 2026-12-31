import type { Command } from 'commander';
import { listHistory } from '../core/history.js';
import { toApkpubError } from '../errors/ApkpubError.js';
import { exitAfterFlush, isInteractive, printJson } from '../utils/output.js';
import { getErrorExitCode } from './exitCodes.js';

export function registerHistoryCommand(program: Command): void {
  program.command('history')
    .description('查看本机正式发布记录，按开始时间倒序排列')
    .option('--app <id>', '按包名筛选')
    .option('--id <publishId>', '查看指定任务')
    .option('--limit <n>', '显示最近 1 至 100 条记录', '20')
    .option('--json', 'JSON 格式输出')
    .action(async (options: { app?: string; id?: string; limit: string; json?: boolean }) => {
      const json = options.json || !isInteractive();
      try {
        const records = await listHistory({ ...options, limit: Number(options.limit) });
        if (json) return printJson({ ok: true, records });
        if (!records.length) process.stderr.write('暂无发布记录\n');
        for (const record of records) {
          const state = record.completed ? `${record.durationMs}ms` : '未完成';
          process.stderr.write(`${record.startedAt}  ${record.appId}  ${record.publishId}  ${state}\n`);
          for (const r of record.results) {
            process.stderr.write(`  ${r.name}  ${r.versionCode ?? '-'}  ${r.status}  ${r.code ?? r.skipReason ?? ''}\n`);
          }
        }
      } catch (err) {
        const error = toApkpubError(err);
        if (json) printJson({ ok: false, error: { code: error.code, message: error.message } });
        else process.stderr.write(`${error.message}\n`);
        await exitAfterFlush(getErrorExitCode(error));
      }
    });
}
