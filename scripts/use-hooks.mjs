/** After `npm install` on somebody's computer: git runs .githooks/pre-push before each push. Never on a build machine. */
import { spawnSync } from 'node:child_process';

if (!process.env.CI && !process.env.WORKERS_CI) spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
