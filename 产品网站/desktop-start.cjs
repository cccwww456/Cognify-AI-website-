const {spawn} = require('node:child_process');
const path = require('node:path');
const entry = 'http://127.0.0.1:8787';

async function ready() {
  try {
    const response = await fetch(entry + '/team-api/status', {signal: AbortSignal.timeout(750)});
    const status = await response.json();
    if (status.service === 'cognify-team' && status.version >= 6) return true;
    if (status.service === 'cognify-team') throw Error('旧版协作服务仍在运行。请在当前任务结束后重启协作服务，再打开工作台。');
    throw Error('8787 端口已被其他服务使用。');
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.name === 'TimeoutError') return false;
    throw error;
  }
}

async function launch() {
  if (await ready()) return;
  const child = spawn(process.execPath, [path.join(__dirname,'team-server.cjs')], {
    cwd: __dirname, detached: true, windowsHide: true, stdio: 'ignore',
    env: {...process.env, HOST:'127.0.0.1', PORT:'8787', COGNIFY_DESKTOP:'1', COGNIFY_ENTRY:path.join(__dirname,'index.html')}
  });
  child.unref();
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise(resolve=>setTimeout(resolve,200));
    if (await ready()) return;
    if (child.exitCode !== null) break;
  }
  throw Error('工作台未能启动。请检查 8787 端口和项目数据目录的写入权限。');
}
launch().catch(error=>{console.error(error.message);process.exitCode=1;});
