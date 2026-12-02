/**
 * 从 AGENT_PROFILE 生成仓库根的 AGENTS.md。
 * 保证「人读的规范文件」和「对话里用的系统提示词」永远同源。
 *
 *   npm run agent:md
 */
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_PROFILE_MARKDOWN } from '@tokusya/shared';

const root = path.resolve(import.meta.dirname, '..');
const target = path.join(root, 'AGENTS.md');

const header = `<!-- 本文件由 \`npm run agent:md\` 从 packages/shared/src/agentProfile.ts 生成，请勿手改。 -->\n\n`;

fs.writeFileSync(target, header + AGENT_PROFILE_MARKDOWN, 'utf8');
console.log(`已生成 ${target}（${AGENT_PROFILE_MARKDOWN.length} 字符）`);
