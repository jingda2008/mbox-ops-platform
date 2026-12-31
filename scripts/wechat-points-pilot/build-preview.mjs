// Private one-page preview. No production mini-program routes or package changes.
// Usage: node scripts/wechat-points-pilot/build-preview.mjs /absolute/new/directory
import {mkdir,writeFile,readFile,copyFile} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {loadMiniModule} from '../load-miniprogram-test-module.mjs'
const root=process.argv[2]
if(!root||!isAbsolute(root))throw new Error('Expected a new absolute preview directory')
const {DEPLOYMENT_DEFAULTS:defaults}=loadMiniModule(new URL('../../miniprogram/config/index.js',import.meta.url))
const project=JSON.parse(await readFile(new URL('../../miniprogram/project.config.json',import.meta.url),'utf8'))
if(project.appid!==defaults.wechatAppId||!defaults.apiBaseUrl.startsWith('https://'))throw new Error('Unexpected app')
await mkdir(root,{mode:0o700})
const put=(p,v)=>writeFile(join(root,p),typeof v==='string'?v:JSON.stringify(v,null,2),{flag:'wx'})
await put('project.config.json',{appid:project.appid,compileType:'miniprogram',miniprogramRoot:'./',projectname:'mbox-owner-points-preview',
  setting:{es6:true,enhance:true,minified:true,urlCheck:true,uploadWithSourceMap:false}})
await put('app.json',{pages:['pages/confirm/index'],window:{navigationBarTitleText:'M-BOX 本人核对',navigationBarBackgroundColor:'#143d32',navigationBarTextStyle:'white'}})
await put('app.js','App({})')
await mkdir(join(root,'pages/confirm'),{recursive:true})
for(const ext of ['js','wxml','wxss']){
  await copyFile(new URL('./confirm.'+ext,import.meta.url),join(root,'pages/confirm/index.'+ext))
}
await mkdir(join(root,'utils'))
for(const file of ['request','auth','table-transfer','table-request-scope','id','format','session','recoverable-command']){
  await copyFile(new URL('../../miniprogram/utils/'+file+'.js',import.meta.url),join(root,'utils/'+file+'.js'))
}
await mkdir(join(root,'config'))
await put('config/index.js','module.exports={getRuntimeConfig:()=>('+JSON.stringify(defaults)+')}')
