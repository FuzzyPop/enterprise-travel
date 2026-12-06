import fs from 'node:fs';
import path from 'node:path';

/**
 * 极简 JSON 文档存储：
 * - 启动时加载 data/db.json
 * - 文件损坏时自动备份为 .corrupt-<时间戳> 并重建
 * - 写入用「临时文件 + rename」保证原子性
 */
export class Store {
  constructor(file) {
    this.file = file;
    this.state = null;
  }

  init(seedFn) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });

    if (fs.existsSync(this.file)) {
      const raw = fs.readFileSync(this.file, 'utf8');
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.users) || !Array.isArray(parsed.trips)) {
          throw new Error('数据结构不符合预期');
        }
        this.state = parsed;
        return this.state;
      } catch (err) {
        const backup = `${this.file}.corrupt-${Date.now()}`;
        fs.renameSync(this.file, backup);
        console.warn(`[store] 数据文件损坏，已备份到 ${backup}（${err.message}），将重新初始化`);
      }
    }

    this.state = seedFn();
    this.flush();
    return this.state;
  }

  flush() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}
