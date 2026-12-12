// The server keeps the evidence images. Only the editing canvas uses approved crops.
function restoredView(s){
 if(!s.cleanSegments?.length)return s;
 const originals=s.originalImages, lines=s.screenText||[];
 s.sourceOriginals=originals;
 s.originalImages=s.cleanSegments.map(p=>p.image);
 s.screenText=s.cleanSegments.map(p=>(p.newFrame?[]:lines[p.source]||[]).filter(l=>l.y>=p.top&&l.y<=p.bottom)
   .map(l=>({...l,y:(l.y-p.top)*100/(p.bottom-p.top)})));
 const key=imgs=>'kk-pins:'+JSON.stringify([s.id||s.name,imgs.map(u=>[u.length,u.slice(-48)]),s.focus||[]]);
 try{
  const dest=key(s.originalImages);
  if(!localStorage.getItem(dest)){
   const mapped={}, old=JSON.parse(localStorage.getItem(key(originals))||'{}');
   for(const [n,loc] of Object.entries(old)){
    const page=s.cleanSegments.findIndex(p=>!p.newFrame&&p.source===loc.page&&loc.y>=p.top&&loc.y<=p.bottom);
    if(page>=0){const p=s.cleanSegments[page];mapped[n]={...loc,page,y:(loc.y-p.top)*100/(p.bottom-p.top)}}
   }
   if(Object.keys(mapped).length)localStorage.setItem(dest,JSON.stringify(mapped));
  }
 }catch{}
 return s;
}
async function restoreChange(op,body){
 const response=await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({op,...body,id:run.id,revision:run.revision})});
 const data=await response.json();if(!response.ok)throw Error(data.error);run=restoredView(data);
}
function restoreModal(title){
 const d=document.createElement('dialog');d.className='restore-dialog';
 const h=document.createElement('h2');h.textContent=title;d.append(h);
 document.body.append(d);d.addEventListener('close',()=>d.remove(),{once:true});d.showModal();return d;
}
function restoreButton(label,fn){
 const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b;
}
async function restoreImage(url){const img=new Image();img.src=url;await img.decode();return img}
function cropCanvas(img,top,bottom,width){
 const c=document.createElement('canvas'),from=Math.round(img.height*top/100),to=Math.round(img.height*bottom/100);
 c.width=width;c.height=Math.max(1,Math.round((to-from)*width/img.width));
 c.getContext('2d').drawImage(img,0,from,img.width,Math.max(1,to-from),0,0,c.width,c.height);return c;
}
// Compare suffix/prefix at equal display width. Blank or repetitive bands give no match.
function matchingRows(a,b){
 const w=a.width, max=Math.min(a.height,b.height)-2;if(max<12)return 0;
 const pixels=c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data;
 const left=pixels(a),right=pixels(b),scores=[];
 for(let n=10;n<=max;n++){
  let diff=0,texture=0,count=0;
  for(let y=1;y<n;y+=2)for(let x=3;x<w-3;x+=3){
   const i=((a.height-n+y)*w+x)*4,j=(y*w+x)*4;
   for(let ch=0;ch<3;ch++){diff+=Math.abs(left[i+ch]-right[j+ch]);texture+=Math.abs(right[j+ch]-right[j-w*4+ch]);count++}
  }
  if(texture/count>4)scores.push([diff/count,n]);
 }
 scores.sort((x,y)=>x[0]-y[0]);const first=scores[0];
 if(!first||first[0]>7||scores.some(([d,n])=>Math.abs(n-first[1])>2&&d<first[0]+2))return 0;
 return first[1];
}
async function openRestorer(){
 if(!run?.originalImages)return;
 const sources=run.sourceOriginals||run.originalImages;
 const d=restoreModal('核对详情长图');
 d.insertAdjacentHTML('beforeend','<p>勾选正文，调整每张截图的上下边界。右侧按上传顺序连续预览。</p><div class="restore-actions"></div><p role="status"></p><div class="restore-grid"><div class="restore-controls"></div><div class="restore-strip" aria-label="连续长图预览"></div></div>');
 const controls=d.querySelector('.restore-controls'),strip=d.querySelector('.restore-strip'),actions=d.querySelector('.restore-actions'),status=d.querySelector('[role=status]');
 let rows=structuredClone(run.restoreDraft||sources.map((_,i)=>({...{keep:true,top:0,bottom:100,blocked:[]},...run.geometry?.[i]})));
 const imgs=[], cards=[];let locked=false;
 function lock(value){locked=value;d.querySelectorAll('button,input').forEach(el=>el.disabled=value)}
 d.oncancel=e=>{e.preventDefault();if(!locked)pause.click()};
 function action(label,task){const btn=restoreButton(label,async()=>{if(locked)return;lock(true);try{await task()}catch(e){status.textContent=e.message}finally{lock(false)}});actions.append(btn);return btn}
 function paint(){
  controls.replaceChildren();strip.replaceChildren();cards.length=0;
  rows.forEach((row,i)=>{
   const card=document.createElement('section');card.className='restore-card';controls.append(card);cards.push(card);
   const header=document.createElement('label'),keep=document.createElement('input');keep.type='checkbox';keep.checked=row.keep;header.append(keep,' 第 '+(i+1)+' 张');card.append(header);
   const band=document.createElement('div');card.append(band);
   for(const [field,label] of [['top','起点 %'],['bottom','终点 %']]){
    const lab=document.createElement('label'),input=document.createElement('input');input.type='number';input.min=0;input.max=100;input.step=.1;input.value=Number(row[field].toFixed(2));lab.append(label,input);band.append(lab);
    input.onchange=()=>{const v=input.valueAsNumber;if(!Number.isFinite(v)||v<0||v>100||(field==='top'?v>=row.bottom:v<=row.top)){input.value=row[field];return}row[field]=v;paint()};
   }
   keep.onchange=()=>{row.keep=keep.checked;paint()};
   if(!row.keep)return;
   const frame=document.createElement('div');frame.className='restore-frame';strip.append(frame);
   frame.title='第 '+(i+1)+' 张';frame.append(cropCanvas(imgs[i],row.top,row.bottom,Math.min(480,imgs[i].width)));
   const visible=(row.blocked||[]).filter(box=>box.y<row.bottom&&box.y+box.h>row.top);
   if(visible.length&&!row.checked){
    const warn=document.createElement('p');warn.textContent='请核对遮挡：'+visible.map(v=>v.label).join('、');card.append(warn);
    for(const box of visible){const marker=document.createElement('i');marker.style.cssText='left:'+box.x+'%;width:'+box.w+'%;top:'+((box.y-row.top)*100/(row.bottom-row.top))+'%;height:'+(box.h*100/(row.bottom-row.top))+'%';frame.append(marker)}
    card.append(restoreButton('已核对，此处无需补图',()=>{row.checked=true;paint()}));
   }
   const replace=document.createElement('input');replace.type='file';replace.accept='image/png,image/jpeg,image/webp';
   const mode=document.createElement('select');
   for(const [value,text] of [['same','同取景补图'],['clean','已裁好的同段正文']]){
    const opt=document.createElement('option');opt.value=value;opt.text=text;mode.append(opt)
   }
   const format=document.createElement('label');format.append('补图类型',mode);card.append(format);
   const lab=document.createElement('label');lab.textContent='上传本段清晰图';lab.append(replace);card.append(lab);
   replace.onchange=async()=>{const f=replace.files[0];if(!f)return;lock(true);try{
    const img=await restoreImage(await readImage(f)),old=await restoreImage(sources[i]);
    if(mode.value==='same'&&Math.abs(img.width/img.height/(old.width/old.height)-1)>.04)throw Error('请选取与原截图比例、取景一致的图片，以保留裁切与标注位置。');
    const replacement=cropCanvas(img,0,100,Math.min(1500,img.width)).toDataURL('image/jpeg',.95);
    if(mode.value==='clean'){row.top=0;row.bottom=100;row.blocked=[];row.newFrame=true}
    row.replacement=replacement;imgs[i]=await restoreImage(replacement);row.checked=false;paint();status.textContent='已替换第 '+(i+1)+' 张，请对照预览核实正文与遮挡。';
   }catch(e){status.textContent=e.message}finally{lock(false)}};
   card.append(restoreButton('查看这一段',()=>frame.scrollIntoView({block:'center'})));
  });
 }
 const pause=action('保存并暂停',async()=>{await restoreChange('restore_draft',{rows});d.close();draw()});
 async function align(){
  let previous=null,count=0,repaired=0;
  for(const [i,row] of rows.entries()){
   if(!row.keep)continue;
   const current=cropCanvas(imgs[i],row.top,row.bottom,64);
   if(previous){
    const p=previous.row,img=imgs[previous.i],near=cropCanvas(img,p.top,p.bottom,64);
    const n=matchingRows(near,current);
    if(n){
     const overlapEnd=row.top+(row.bottom-row.top)*n/current.height;
     const edge=p.bottom-(p.bottom-p.top)*n/near.height;
     const fixed=new Set(),target=cropCanvas(img,0,100,img.width);
     for(const box of p.blocked||[]){
      if(p.checked||box.y<edge||box.y+box.h>p.bottom)continue;
      const y=row.top+(box.y-edge)*(overlapEnd-row.top)/(p.bottom-edge);
      const height=box.h*(overlapEnd-row.top)/(p.bottom-edge);
      if(!row.checked&&(row.blocked||[]).some(o=>o.x<box.x+box.w&&o.x+o.w>box.x&&o.y<y+height&&o.y+o.h>y))continue;
      const other=imgs[i],ctx=target.getContext('2d');
      ctx.drawImage(other,other.width*box.x/100,other.height*y/100,other.width*box.w/100,other.height*height/100,
       img.width*box.x/100,img.height*box.y/100,img.width*box.w/100,img.height*box.h/100);
      fixed.add(box);
     }
     if(fixed.size){
      p.replacement=target.toDataURL('image/jpeg',.95);imgs[previous.i]=await restoreImage(p.replacement);
      p.blocked=p.blocked.filter(b=>!fixed.has(b));repaired+=fixed.size;
     }
     row.top=overlapEnd;count++;
    }
   }
   previous={row,i};
  }
  paint();status.textContent='已裁去 '+count+' 处重复，用相邻截图补回 '+repaired+' 处遮挡。请核对接缝，缺少内容时可保存并补图。';
 }
 action('检测重复接缝',align);
 if(configured && sources.some((_,i)=>!run.geometry?.[i]))action('识别缺少的正文边界',async()=>{
  for(let i=0;i<sources.length;i++){if(run.geometry?.[i])continue;status.textContent='识别第 '+(i+1)+' / '+sources.length+' 张…';await restoreChange('restore_scan',{index:i});rows[i]={...rows[i],...run.geometry[i]};paint();lock(true)}
  status.textContent='正文边界已识别，请核对连续预览。';
 });
 action('确认底图，继续修订',async()=>{
  const segments=[];for(const [i,row] of rows.entries()){
   if(!row.keep)continue;
   if(!row.checked&&row.blocked?.some(b=>b.y<row.bottom&&b.y+b.h>row.top))throw Error('第 '+(i+1)+' 张有待核对的遮挡。可补图，或保存并暂停。');
   segments.push({source:i,top:row.top,bottom:row.bottom,newFrame:!!row.newFrame,image:cropCanvas(imgs[i],row.top,row.bottom,Math.min(imgs[i].width,1600)).toDataURL('image/jpeg',.95)});
  }
  await restoreChange('restore_save',{segments,rows,style:rows.find(r=>r.keep&&r.style)?.style});d.close();draw()
 });
 lock(true);try{for(let i=0;i<sources.length;i++)imgs.push(await restoreImage(rows[i].replacement||sources[i]));paint();status.textContent=run.geometry?.some(Boolean)?'请确认保留范围及接缝，再保存底图。':'尚无自动边界。可手动裁切或使用模型识别。';if(!run.restoreDraft&&rows.length>1&&run.geometry?.every(Boolean))await align()}catch(e){status.textContent='原图读取失败：'+e.message}finally{lock(false)}
}
let loadedBrand=null,brandFamily='';
async function resolveFace(style){
 if(!style?.file)return style?.font==='serif'?'serif':'sans-serif';
 if(loadedBrand!==style.file){
  const face=new FontFace('Merchant'+Date.now(),Uint8Array.from(atob(style.file),c=>c.charCodeAt(0)));
  await face.load();document.fonts.add(face);brandFamily=face.family;loadedBrand=style.file;
 }
 return brandFamily;
}
function noteCanvas(note,s,family){
 const width=800,pad=32,canvas=document.createElement('canvas'),ctx=canvas.getContext('2d'),rows=[];
 const size=width*(s.size||3)/100;
 for(const [i,paragraph] of note.entries()){
  const px=Math.round(size*(i?1:1.22)),font=(i?s.weight||400:700)+' '+px+'px '+family;
  ctx.font=font;
  for(const text of paragraph.split('\n')){
   let line='';
   for(const ch of text){if(line&&ctx.measureText(line+ch).width>width-2*pad){rows.push({line,font,px});line=''}line+=ch}
   rows.push({line,font,px});
  }
 }
 canvas.width=width;canvas.height=pad*2+rows.reduce((h,r)=>h+Math.ceil(r.px*1.5),0);
 ctx.fillStyle='#fff';ctx.fillRect(0,0,width,canvas.height);ctx.fillStyle=s.color||'#242424';ctx.textBaseline='top';
 let y=pad;for(const r of rows){ctx.font=r.font;ctx.fillText(r.line,pad,y);y+=Math.ceil(r.px*1.5)}
 return canvas;
}
async function paintNotes(){
 const note=run?.versions.at(-1).blocks[3],s=run?.noteStyle||{},el=document.querySelector('#preview .original-pages .note');
 if(!el||!note?.[1])return;
 try{const canvas=noteCanvas(note,s,await resolveFace(s));if(!el.isConnected)return;
 el.querySelectorAll('h3,p,canvas').forEach(child=>child.remove());el.prepend(canvas);el.style.padding='0';canvas.style.cssText='display:block;width:100%;height:auto';canvas.setAttribute('aria-label',note.join(' '))}
 catch{$('message').textContent='品牌字体未能载入，请在文字样式中重新选择。'}
}
function openStyle(){
 const d=restoreModal('修订说明的文字样式'),s={font:'sans',size:3,weight:400,color:'#242424',...run.noteStyle};
 d.insertAdjacentHTML('beforeend','<p>对照详情页正文调整新增说明。已知品牌字体时，可以直接上传。</p><div class="restore-style"><label>字体风格<select><option value="sans">黑体</option><option value="serif">宋体</option></select></label><label>字号（占图宽 %）<input type="number" min="1.5" max="8" step=".1"></label><label>字色<input type="color"></label><label>品牌字体（TTF / OTF）<input type="file" accept=".ttf,.otf"></label></div><p role="status"></p><div class="type-proof"></div>');
 const [size,color,file]=d.querySelectorAll('input'),family=d.querySelector('select'),proof=d.querySelector('.type-proof'),msg=d.querySelector('[role=status]');
 const sample=run.versions.at(-1).blocks[3];const note=sample[1]?sample:['尺码说明','此处预览新增说明的字体与行距。'];
 const detected=run.geometry?.find(g=>g?.style)?.style||(run.cleanSegments||[]).find(seg=>seg?.style)?.style;
 const basis=detected||{font:'sans',weight:400,color:'#242424',size:3};
 const original=document.createElement('section'),caption=document.createElement('h3');
 caption.textContent=(detected?'原图识别的字体风格':'默认匹配样式')+' · '+(basis.font==='serif'?'宋体':'黑体')+' · 图宽的 '+basis.size+'%';
 original.append(caption,noteCanvas(note,basis,basis.font==='serif'?'serif':'sans-serif'));
 original.className='type-proof';d.querySelector('.restore-style').before(original);
 family.value=s.font;size.value=s.size;color.value=s.color;let ticket=0;
 async function preview(){const current=++ticket;try{const f=await resolveFace(s);if(current===ticket){proof.replaceChildren(noteCanvas(note,s,f));msg.textContent=s.name||'使用所选字体风格'}}catch{msg.textContent='字体无法读取，请重新选择'}}
 family.onchange=()=>{s.font=family.value;delete s.file;delete s.name;file.value='';preview()};
 size.oninput=()=>{if(size.validity.valid&&size.value){s.size=+size.value;preview()}};color.oninput=()=>{s.color=color.value;preview()};
 file.onchange=async()=>{const f=file.files[0];if(!f)return;if(f.size>5000000){msg.textContent='字体须小于 5 MB';return}s.file=(await readImage(f)).split(',')[1];s.name=f.name;preview()};
 const save=restoreButton('应用样式',async()=>{save.disabled=true;try{await resolveFace(s);await restoreChange('restore_style',{style:s});d.close();draw()}catch(e){msg.textContent=e.message}finally{save.disabled=false}});
 d.append(actionRow(save,restoreButton('取消',()=>d.close())));preview();
}
