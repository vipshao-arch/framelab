const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
  const url = process.env.FRAME_LAB_URL || 'http://127.0.0.1:18767/';
  for(const name of ['', 'app.js', 'browser-api.js', 'formats.json', 'vendor/ffmpeg.js', 'vendor/814.ffmpeg.js', 'vendor/ffmpeg-core.js', 'vendor/ffmpeg-core.wasm']){
    const response = await fetch(new URL(name,url));
    assert.equal(response.status,200,`HTTP ${name}`);
    if(name.endsWith('.wasm')){
      const bytes=new Uint8Array(await response.arrayBuffer());
      assert.ok(bytes.length>30000000);
      assert.deepEqual(Array.from(bytes.slice(0,4)),[0,97,115,109]);
    }else await response.body.cancel();
  }
  let executablePath=process.env.CHROMIUM_PATH;
  if(!executablePath&&process.platform==='win32'){
    const cache=path.join(process.env.LOCALAPPDATA,'ms-playwright');
    for(const directory of fs.readdirSync(cache).filter(n=>n.startsWith('chromium-')).reverse()){
      const candidate=path.join(cache,directory,'chrome-win64','chrome.exe');
      if(fs.existsSync(candidate)){executablePath=candidate;break;}
    }
  }
  const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
  try{
    const page=await browser.newPage({acceptDownloads:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.locator('#demo').waitFor({state:'visible'});
    await page.waitForFunction(()=>!document.querySelector('#demo').disabled,{timeout:120000});
    const capability=await page.locator('#format-count').innerText();
    while(await page.locator('#variants .scheme').count()>1){
      await page.locator('#variants .remove').last().click();
    }
    await page.getByRole('button',{name:'没有素材？试用示例视频'}).click();
    await page.locator('#clear').waitFor({state:'visible',timeout:120000});
    assert.equal(await page.locator('#state').innerText(),'转码完成',await page.locator('#notice').innerText());
    assert.equal(await page.locator('#grid .card').count(),2);
    assert.equal(await page.locator('#results tr').count(),2);
    const downloadPromise=page.waitForEvent('download');
    await page.locator('#results tr').last().getByRole('link',{name:/下载/}).click();
    const download=await downloadPromise;
    const downloaded=await download.path();
    assert.ok(fs.statSync(downloaded).size>1000);
    assert.match(download.suggestedFilename(),/\.mp4$/);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({url,capability,state:await page.locator('#state').innerText(),download:download.suggestedFilename(),bytes:fs.statSync(downloaded).size}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
