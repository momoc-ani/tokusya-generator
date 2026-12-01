import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

/** 把交互查看器和模型一并封装进 HTML，双击即可离线查看。 */
async function main() {
  const [modelPath, output] = process.argv.slice(2);
  if (!modelPath || path.extname(output??'').toLowerCase()!=='.html') {
    throw new Error('使用 node preview.mjs body.glb preview.html');
  }
  const bytes = await fs.readFile(modelPath);
  if (bytes.toString('ascii',0,4)!=='glTF') throw new Error('输入文件不是二进制 glTF');
  const entry = fileURLToPath(new URL('./browser-view.mjs',import.meta.url));
  const result = await build({configFile:false,logLevel:'silent',publicDir:false,
    build:{lib:{entry,formats:['iife'],name:'VehicleViewer'},write:false,reportCompressedSize:false}});
  const bundle = (Array.isArray(result) ? result[0] : result).output.find(chunk=>chunk.type==='chunk');
  const html = [
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>车辆模型</title><style>*{box-sizing:border-box}body{margin:0;background:#eef1f2;color:#182727;font:14px Inter,system-ui,sans-serif}main{position:fixed;inset:0}canvas{display:block;touch-action:none}header{position:absolute;left:5%;top:5%;pointer-events:none}h1{font-size:clamp(22px,3vw,34px);letter-spacing:-.035em;margin:0}p{margin:6px 0;color:#4c6165}nav{position:absolute;left:5%;bottom:5%;display:flex;gap:5px}button{border:1px solid #bcc7c8;border-radius:6px;background:#fafcfc;color:#233a3e;padding:7px 12px;cursor:pointer}button:focus-visible{outline:2px solid #246074}small{position:absolute;bottom:6%;right:5%;color:#4c6165}@media(max-width:580px){small{bottom:12%;left:5%}}</style>',
    '<main><header><h1>车辆模型</h1><p id="sizes">正在读取模型…</p></header><nav aria-label="视角"><button data-view="angle">斜前方</button><button data-view="side">侧面</button><button data-view="top">俯视</button></nav><small>拖动旋转 · 滚轮或双指缩放</small></main>',
    '<script id="model" type="application/octet-stream">'+bytes.toString('base64')+'</script>',
    '<script>'+bundle.code.replace(/<\/script/gi,'<\\/script')+'</script></html>',
  ].join('\n');
  await fs.mkdir(path.dirname(output),{recursive:true});
  await fs.writeFile(output,html);
  console.log('已生成离线查看器 '+output);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
