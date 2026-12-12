const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let run=null,busy=false,configured=false;
async function openSheet(file){
  if(file.size>8e6)throw Error('请选择小于 8 MB 的 .xlsx 文件');
  const buffer=await file.arrayBuffer(), view=new DataView(buffer), bytes=new Uint8Array(buffer);
  const u16=i=>view.getUint16(i,true), u32=i=>view.getUint32(i,true);
  let end=buffer.byteLength-22;
  while(end>=0 && u32(end)!==0x06054b50)end--;
  if(end<0)throw Error('请使用未加密的 .xlsx 工作簿');
  const entries=new Map(), decoder=new TextDecoder();
  let offset=u32(end+16);
  for(let i=0;i<u16(end+10);i++){
    if(u32(offset)!==0x02014b50)throw Error('工作簿目录损坏');
    const length=u16(offset+28), name=decoder.decode(bytes.subarray(offset+46,offset+46+length));
    entries.set(name,{offset:u32(offset+42),size:u32(offset+20),plain:u32(offset+24),method:u16(offset+10)});
    offset+=46+length+u16(offset+30)+u16(offset+32);
  }
  async function xml(name){
    const entry=entries.get(name);
    if(!entry||entry.plain>12e6)throw Error('工作表缺失或过大，请拆分文件');
    const start=entry.offset+30+u16(entry.offset+26)+u16(entry.offset+28);
    let data=new Blob([bytes.slice(start,start+entry.size)]).stream();
    if(entry.method===8)data=data.pipeThrough(new DecompressionStream('deflate-raw'));
    else if(entry.method!==0)throw Error('不支持此工作簿压缩格式');
    const doc=new DOMParser().parseFromString(await new Response(data).text(),'application/xml');
    if(doc.querySelector('parsererror'))throw Error('表格格式异常');
    return doc;
  }
  const book=await xml('xl/workbook.xml'), rel=await xml('xl/_rels/workbook.xml.rels');
  const paths=new Map([...rel.querySelectorAll('Relationship')].map(r=>[r.getAttribute('Id'),new URL(r.getAttribute('Target'),'https://sheet.local/xl/').pathname.slice(1)]));
  const sheets=[...book.querySelectorAll('sheet')].map(s=>({name:s.getAttribute('name'),path:paths.get(s.getAttribute('r:id'))})).filter(s=>s.path&&entries.has(s.path)&&s.path.includes('/worksheets/'));
  if(!sheets.length)throw Error('没有可读取的工作表');
  const strings=entries.has('xl/sharedStrings.xml')?[...(await xml('xl/sharedStrings.xml')).querySelectorAll('si')].map(el=>el.textContent):[];
  async function rows(sheet){
    const doc=await xml(sheet.path);
    return [...doc.querySelectorAll('sheetData > row')].map(row=>{
      const cells={};
      for(const c of row.querySelectorAll('c')){
        const key=c.getAttribute('r')?.replace(/\d/g,'');if(!key)continue;
        const value=c.querySelector('v')?.textContent||'';
        cells[key]=c.getAttribute('t')==='s'?strings[Number(value)]:c.querySelector('is')?.textContent??value;
      }
      return cells;
    }).filter(row=>Object.values(row).some(Boolean));
  }
  return {sheets,rows};
}
function reviewTopics(groups, minimum) {
  const buckets=[[],[],[],[],[]];
  groups.forEach((rows,category)=>{
    const topics=new Map();
    for(const row of rows){
      const title=row.topic || row.q;
      const topic=topics.get(title)||{title,q:row.q,count:0,rows:[]};
      topic.rows.push(row);topic.count+=row.count;
      topics.set(title,topic);
    }
    for(const topic of topics.values()){
      buckets[category===0 && topic.count<minimum?4:category].push(topic);
    }
  });
  return buckets.map(bucket=>bucket.sort((a,b)=>b.count-a.count));
}

function groupQuestions(text){
  const counts=new Map();
  for(const line of text.split(/\r?\n/)){const q=line.trim();if(q)counts.set(q,(counts.get(q)||0)+1)}
  const groups=[[],[],[],[]];
  const evidence=(run.facts||[]).join('\n')+'\n'+run.versions.at(-1).blocks.map(b=>b.join('\n')).join('\n');
  const evidenceId=pattern=>{
    const index=(run.facts||[]).findIndex(line=>pattern.test(line));
    return index<0?undefined:'E'+(index+1);
  };
  for(const [q,count] of counts){
    let group=3;
    if(/我的订单|物流|之前能到|之前到|下单.*能到|单号|催发货|到货|发货|帮我查|适合我|我穿.*好看|我.*选什么码/.test(q))group=2;
    else if(/多重|重量/.test(q)&&/重量[：:]?\s*\d/.test(evidence)||/容量|多少升/.test(q)&&/容量[：:]?\s*\d/.test(evidence))group=1;
    else if(/胸围|胸宽|量法|测量方式|电脑|笔记本|英寸|机型|材质|成分|内衬|起球|厚度|尺寸|衣长|袖长|容量|多重|重量/.test(q))group=0;
    if(sampleKey(run)==='izzue'){
      if(q===garmentQuestions[1]&&evidenceId(/面料|聚酯纤维/)) group=1;
      if(q===garmentQuestions[2]) group=2;
    }
    const item={q,count};
    if(sampleKey(run)==='izzue' && /2xl/i.test(q) && /58/.test(q) && /胸围|胸宽/.test(q) && /平铺|一圈|半圈|整圈|单面/.test(q)){
      group=0;item.topic='2XL 胸围 58 厘米的量法';item.eid=evidenceId(/2XL.*58/i);
      if((run.versions.at(-1)?.blocks?.[3]?.[1]||'').match(/58.*平铺|平铺.*58/))group=1;
    }
    if(sampleKey(run)==='izzue' && q===garmentQuestions[0])item.eid=evidenceId(/2XL.*58/i);
    if(sampleKey(run)==='izzue' && q===garmentQuestions[1])item.eid=evidenceId(/面料|聚酯纤维/);
    groups[group].push(item);
  }
  return groups;
}
let batchCache=null;
let consultationDraft=null;
function sampleWorkbook(){
  const bytes=Uint8Array.from(atob('UEsDBBQAAAAIAHlFjF1Gx01IlQAAAM0AAAAQAAAAZG9jUHJvcHMvYXBwLnhtbE3PTQvCMAwG4L9SdreZih6kDkQ9ip68zy51hbYpbYT67+0EP255ecgboi6JIia2mEXxLuRtMzLHDUDWI/o+y8qhiqHke64x3YGMsRoPpB8eA8OibdeAhTEMOMzit7Dp1C5GZ3XPlkJ3sjpRJsPiWDQ6sScfq9wcChDneiU+ixNLOZcrBf+LU8sVU57mym/8ZAW/B7oXUEsDBBQAAAAIAHlFjF12uP8M7QAAACsCAAARAAAAZG9jUHJvcHMvY29yZS54bWzNks9qwzAMh19l+J4oTqAHk/qystMGgxU2djO22prFf7A1kr79Eq9NGdsD7Gjp50+fQL2OQoeEzylETGQx301u8FnouGUnoigAsj6hU7meE35uHkJyiuZnOkJU+kMdEdqm2YBDUkaRggVYxZXIZG+00AkVhXTBG73i42caCsxowAEdesrAaw5MLhPjeRp6uAEWGGFy+buAZiWW6p/Y0gF2SU7ZrqlxHOuxK7l5Bw5vT48vZd3K+kzKa5x/ZSvoHHHLrpNfu/vd/oHJtmk3FW8rzve8E00rGv6+uP7wuwm7YOzB/mPjq6Ds4dddyC9QSwMEFAAAAAgAeUWMXZlcnCMQBgAAnCcAABMAAAB4bC90aGVtZS90aGVtZTEueG1s7Vpbc9o4FH7vr9B4Z/ZtC8Y2gba0E3Npdtu0mYTtTh+FEViNbHlkkYR/v0c2EMuWDe2STbqbPAQs6fvORUfn6Dh58+4uYuiGiJTyeGDZL9vWu7cv3uBXMiQRQTAZp6/wwAqlTF61WmkAwzh9yRMSw9yCiwhLeBTL1lzgWxovI9bqtNvdVoRpbKEYR2RgfV4saEDQVFFab18gtOUfM/gVy1SNZaMBE1dBJrmItPL5bMX82t4+Zc/pOh0ygW4wG1ggf85vp+ROWojhVMLEwGpnP1Zrx9HSSICCyX2UBbpJ9qPTFQgyDTs6nVjOdnz2xO2fjMradDRtGuDj8Xg4tsvSi3AcBOBRu57CnfRsv6RBCbSjadBk2PbarpGmqo1TT9P3fd/rm2icCo1bT9Nrd93TjonGrdB4Db7xT4fDronGq9B062kmJ/2ua6TpFmhCRuPrehIVteVA0yAAWHB21szSA5ZeKfp1lBrZHbvdQVzwWO45iRH+xsUE1mnSGZY0RnKdkAUOADfE0UxQfK9BtorgwpLSXJDWzym1UBoImsiB9UeCIcXcr/31l7vJpDN6nX06zmuUf2mrAaftu5vPk/xz6OSfp5PXTULOcLwsCfH7I1thhyduOxNyOhxnQnzP9vaRpSUyz+/5CutOPGcfVpawXc/P5J6MciO73fZYffZPR24j16nAsyLXlEYkRZ/ILbrkETi1SQ0yEz8InYaYalAcAqQJMZahhvi0xqwR4BN9t74IyN+NiPerb5o9V6FYSdqE+BBGGuKcc+Zz0Wz7B6VG0fZVvNyjl1gVAZcY3zSqNSzF1niVwPGtnDwdExLNlAsGQYaXJCYSqTl+TUgT/iul2v6c00DwlC8k+kqRj2mzI6d0Js3oMxrBRq8bdYdo0jx6/gX5nDUKHJEbHQJnG7NGIYRpu/AerySOmq3CEStCPmIZNhpytRaBtnGphGBaEsbReE7StBH8Waw1kz5gyOzNkXXO1pEOEZJeN0I+Ys6LkBG/HoY4SprtonFYBP2eXsNJweiCy2b9uH6G1TNsLI73R9QXSuQPJqc/6TI0B6OaWQm9hFZqn6qHND6oHjIKBfG5Hj7lengKN5bGvFCugnsB/9HaN8Kr+ILAOX8ufc+l77n0PaHStzcjfWfB04tb3kZuW8T7rjHa1zQuKGNXcs3Ix1SvkynYOZ/A7P1oPp7x7frZJISvmlktIxaQS4GzQSS4/IvK8CrECehkWyUJy1TTZTeKEp5CG27pU/VKldflr7kouDxb5OmvoXQ+LM/5PF/ntM0LM0O3ckvqtpS+tSY4SvSxzHBOHssMO2c8kh22d6AdNfv2XXbkI6UwU5dDuBpCvgNtup3cOjiemJG5CtNSkG/D+enFeBriOdkEuX2YV23n2NHR++fBUbCj7zyWHceI8qIh7qGGmM/DQ4d5e1+YZ5XGUDQUbWysJCxGt2C41/EsFOBkYC2gB4OvUQLyUlVgMVvGAyuQonxMjEXocOeXXF/j0ZLj26ZltW6vKXcZbSJSOcJpmBNnq8reZbHBVR3PVVvysL5qPbQVTs/+Wa3InwwRThYLEkhjlBemSqLzGVO+5ytJxFU4v0UzthKXGLzj5sdxTlO4Ena2DwIyubs5qXplMWem8t8tDAksW4hZEuJNXe3V55ucrnoidvqXd8Fg8v1wyUcP5TvnX/RdQ65+9t3j+m6TO0hMnHnFEQF0RQIjlRwGFhcy5FDukpAGEwHNlMlE8AKCZKYcgJj6C73yDLkpFc6tPjl/RSyDhk5e0iUSFIqwDAUhF3Lj7++TaneM1/osgW2EVDJk1RfKQ4nBPTNyQ9hUJfOu2iYLhdviVM27Gr4mYEvDem6dLSf/217UPbQXPUbzo5ngHrOHc5t6uMJFrP9Y1h75Mt85cNs63gNe5hMsQ6R+wX2KioARq2K+uq9P+SWcO7R78YEgm/zW26T23eAMfNSrWqVkKxE/Swd8H5IGY4xb9DRfjxRiraaxrcbaMQx5gFjzDKFmON+HRZoaM9WLrDmNCm9B1UDlP9vUDWj2DTQckQVeMZm2NqPkTgo83P7vDbDCxI7h7Yu/AVBLAwQUAAAACAB5RYxdVBTLBp8EAABaEQAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbMVYXU/bVhj+K5Yr9bLOsePEaZNIK9u0Sp2EirpNvTPkhFh17Mw2pN1VSifIVNrQFQZsoBYqOtZpsAnGICnlz8Qfuepf2Dm2sc+8HjzNF73J8fl4Xj/Pq/f4OSfltm7cNRsQWsy9pqqZFbZhWa2rHGdONWBTNq/oLaihmbpuNGULdY1pzmwZUK75oKbK8blcgWvKisZWy/7YuFEt6zOWqmhw3GDMmWZTNu5fh6rerrCAPR+4pUw3LDzAVcsteRpOQOt2a9xAPS6KUlOaUDMVXWMMWK+wH4GrY6CEAf6KLxTYNolnBkuZ1PW7uHOjVmFzLA6tQeb+REtV/Jcxlt66CevWGFRVFJBnGXnKUmbhOFpWYSd1y9KbeB7RtGQLDdUN/Ruo+e+EKkRrEZnWvxYHQcKgWOPXIWE20oNJkc/nzD/1E4sSNSmbcExXv1RqVqPCSixTg3V5RrVu6e3PYJgsEceb0lXT/2XawVqQZ5mpGROxCcGIQVPRgla+FyaZAPA0AB8C+ARA4ikAIQQIvtCAmS/rY9mSq2VDbzMGXo2i4QecG6RD0XBxTFgGGlcQwqpeviSIxULu2uVLfD6fE1Er8KKQx32QL4nXypyF4uO13FQY6zo9Fg8kwY8FCqWi34oAtwJAI++LNXZRrEKRx1hRAn7MnFQo4VbISyARi0N6I9F8JJr3g+P9MVsFZW6WFMFTXnzjzp3bnzCj77vuYMF+0/G2fn0fbRra/r3vvnjgbe2OFhYZ/qubjPfw2P7p0J5fdzc7jCgx9pM194+Dd28WnbV9++Rg9Kw/Wui5P35r753a/Vdo3DtbQ1PuYGV43LE3umhqtHLmTz2/QLMQaRYIzXxCs5BJMw39oTTnI815QrOQ0JzPpJmG/lCaxUizSGjOJzSLmTTT0LFMLBDrerwy2twOdS2tXsy8EDEvEMzFBPNCJuY0dDbmxYh5kWBeSDAvZmJOQ2PmiGNcUVjG3qmzuBAUVVBFzsohKqGLVUiRColQUUyokDKpoKHt3v5wsONs9J3D1dR0lyKiJYKolCBaykSUhkb8vK2X3vaj0UbHe/XAXd5NpQtyscfmCMKlBOFw8v8ypsKd5bcRa5xeP9XprImTASBdMpekTTPo/0iblmlvfwdl1zsdOM+X3d1Hdr+Xzjk2dvAPZ09aO8jm7VS4d7Y+HBwFQKfzZHjSRQlP4RwbMyCdGSStGWTzZircebxt//YyZLt85PYPUgjHrgpIWwVJXwXZjJUKxzW8txiWce8FKu/0wohdEZC2CJK+CLIZIxU+6szZS11ncc778y9ncyf4KAfkU5jHrghIWwRJXwTZjJEKD0rCWT06r5A0wrEZAtINQdIOQTY/pMLJPYjPTJvbzg/rTnfJ7s6jnA8HHaQiRULshIC0QpD0QpDNDKlwp/vUeXjg/nKGjXzzLTr/uXMn+ES4vzPqfGc/ez08fo0OlykqYpsEpE+CpFFSv8AZP+BIBcq/t7eNzlJ276l3+POwP0/fqhxxOcX/OnwuG9OKZjIqusZX2NyVItpbRnDZDjqW3vJvu8Ft339sQLkGDbwAzdd13Trv4Ctw9HdK9W9QSwMEFAAAAAgAeUWMXXzzo9xRAgAA9gkAAA0AAAB4bC9zdHlsZXMueG1s3VbbitswEP0V4Q+ok5g1cUnyUENgoS0Luw99VWI5EejiyvKS9Os7Izl2s6tZKH2rTfDMHJ25G2fT+6sSz2chPLtoZfptdva++5zn/fEsNO8/2U4YQFrrNPegulPed07wpkeSVvlqsShzzaXJdhsz6L32PTvawfhttsjy3aa1ZrYss2iAo1wL9srVNqu5kgcnw1mupbpG8woNR6usYx5SEUgGS/8rwsuoYZajHy2NdWjMY4Tw6MGpVGpKYJVFw27Tce+FM3tQAicY30FslF+uHWRwcvy6XD1kMyE8IMjBuka4uzqjabdRovVAcPJ0xqe3XY6g91aD0Eh+soaHHG6MUQC3R6HUM47oR3vn+9Ky2OvHBtvMsNSbCAmNYnQTFfT/p7fo+5/dsk6+Wv9lgGpM0H8O1osnJ1p5CfqlvY8/hQ6J3EWfrAyXY5t9x51Tswt2GKTy0ozaWTaNMO9qA/eeH2Cp7/zD+Ua0fFD+ZQK32Sx/E40cdDWdesKyxlOz/BVnuCynzYRY0jTiIpp6VN3pEEQGAkQdLyS8RfbhSiMUJ2JpBDEqDpUBxYksKs7/VM+arCdiVG7rJLImOWuSE1kppA43FSfNqeBKV1pVRVGWVEfrOplBTfWtLPGX9kblhgwqDkb6u17T06Y35OM9oGb60YZQldKbSFVK9xqRdN+QUVXpaVNxkEFNgdodjJ+OgzuV5hQFTpXKjXqDaaSqKAR3Mb2jZUl0p8Q7PR/qLSmKqkojiKUzKAoKwbeRRqgMMAcKKYrwHXzzPcpv36l8/qe3+w1QSwMEFAAAAAgAeUWMXZeKuxzAAAAAEwIAAAsAAABfcmVscy8ucmVsc52SuW7DMAxAf8XQnjAH0CGIM2XxFgT5AVaiD9gSBYpFnb+v2qVxkAsZeT08EtweaUDtOKS2i6kY/RBSaVrVuAFItiWPac6RQq7ULB41h9JARNtjQ7BaLD5ALhlmt71kFqdzpFeIXNedpT3bL09Bb4CvOkxxQmlISzMO8M3SfzL38ww1ReVKI5VbGnjT5f524EnRoSJYFppFydOiHaV/Hcf2kNPpr2MitHpb6PlxaFQKjtxjJYxxYrT+NYLJD+x+AFBLAwQUAAAACAB5RYxd6EksY0oBAAApAgAADwAAAHhsL3dvcmtib29rLnhtbI1RQU7DMBD8SuQHkLaCSlRNL1RAJQQVRb07yYasanuj9baF/oEjN048oOIDPKeIZ+AkiqjEhZM9s6vxzHi8JV6lRKvoyRrnE1WKVKM49lkJVvsTqsCFSUFstQTIj7GvGHTuSwCxJh70esPYanRqMu605hwfAxLIBMkFsiaWCFv/O69htEGPKRqU50Q1dwMqsujQ4g7yRPVU5EvaXhPjjpxos8iYjElUvx0sgQWzP/SiNvmgU98wotN7HYwkatgLggWyl2aj0dfB4wbCcovWQpdoBHiqBa6Y1hW6x1ompIiPYjQ9dGdb4oj/UyMVBWYwpWxtwUnbI4OpDTpfYuVV5LSFRB32719vL9/7j8Pnax0rvDPL24gSvB0VxiMMA57lrcvOWg4FOshvg5oPfKgpm3NUH43O4PSsfx7qWBtzEbg7d0M675J2vzT5AVBLAwQUAAAACAB5RYxdJB6boq0AAAD4AQAAGgAAAHhsL19yZWxzL3dvcmtib29rLnhtbC5yZWxztZE9DoMwDIWvEuUANVCpQwVMXVgrLhAF8yMSEsWuCrcvhQGQOnRhsp4tf+/JTp9oFHduoLbzJEZrBspky+zvAKRbtIouzuMwT2oXrOJZhga80r1qEJIoukHYM2Se7pminDz+Q3R13Wl8OP2yOPAPMLxd6KlFZClKFRrkTMJotjbBUuLLTJaiqDIZiiqWcFog4skgbWlWfbBPTrTneRc390WuzeMJrt8McHh0/gFQSwMEFAAAAAgAeUWMXWWQeZIZAQAAzwMAABMAAABbQ29udGVudF9UeXBlc10ueG1srZNNTsMwEIWvEmVbJS4sWKCmG2ALXXABY08aq/6TZ1rS2zNO2kqgEhWFTax43rzPnpes3o8RsOid9diUHVF8FAJVB05iHSJ4rrQhOUn8mrYiSrWTWxD3y+WDUMETeKooe5Tr1TO0cm+peOl5G03wTZnAYlk8jcLMakoZozVKEtfFwesflOpEqLlz0GBnIi5YUIqrhFz5HXDqeztASkZDsZGJXqVjleitQDpawHra4soZQ9saBTqoveOWGmMCqbEDIGfr0XQxTSaeMIzPu9n8wWYKyMpNChE5sQR/x50jyd1VZCNIZKaveCGy9ez7QU5bg76RzeP9DGk35IFiWObP+HvGF/8bzvERwu6/P7G81k4af+aL4T9efwFQSwECFAMUAAAACAB5RYxdRsdNSJUAAADNAAAAEAAAAAAAAAAAAAAAgAEAAAAAZG9jUHJvcHMvYXBwLnhtbFBLAQIUAxQAAAAIAHlFjF12uP8M7QAAACsCAAARAAAAAAAAAAAAAACAAcMAAABkb2NQcm9wcy9jb3JlLnhtbFBLAQIUAxQAAAAIAHlFjF2ZXJwjEAYAAJwnAAATAAAAAAAAAAAAAACAAd8BAAB4bC90aGVtZS90aGVtZTEueG1sUEsBAhQDFAAAAAgAeUWMXVQUywafBAAAWhEAABgAAAAAAAAAAAAAAIABIAgAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbFBLAQIUAxQAAAAIAHlFjF1886PcUQIAAPYJAAANAAAAAAAAAAAAAACAAfUMAAB4bC9zdHlsZXMueG1sUEsBAhQDFAAAAAgAeUWMXZeKuxzAAAAAEwIAAAsAAAAAAAAAAAAAAIABcQ8AAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgAeUWMXehJLGNKAQAAKQIAAA8AAAAAAAAAAAAAAIABWhAAAHhsL3dvcmtib29rLnhtbFBLAQIUAxQAAAAIAHlFjF0kHpuirQAAAPgBAAAaAAAAAAAAAAAAAACAAdERAAB4bC9fcmVscy93b3JrYm9vay54bWwucmVsc1BLAQIUAxQAAAAIAHlFjF1lkHmSGQEAAM8DAAATAAAAAAAAAAAAAACAAbYSAABbQ29udGVudF9UeXBlc10ueG1sUEsFBgAAAAAJAAkAPgIAAAAUAAAAAA=='),c=>c.charCodeAt(0));
  return new File([bytes],'IZZUE-针织开衫-客服记录.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
function bindBatch(){
  const mode=$('entryMode'), input=$('questions'), file=$('sheetFile');
  const status=$('sheetStatus'), submit=$('classify');
  if(consultationDraft?.id!==run.id){
    consultationDraft={id:run.id, mode:run.questionsText&&!run.demo?'text':'excel',
      file:run.demo==='izzue'?sampleWorkbook():null, text:run.demo==='izzue'?'':run.questionsText||'',
      records:'', status:''};
  }
  const draft=consultationDraft;
  let revision=0;
  function render(){
    const excel=draft.mode==='excel';
    mode.value=draft.mode;
    $('excelEntry').hidden=!excel;
    $('textEntry').hidden=excel;
    status.textContent=excel?draft.status:'';
    submit.disabled=!(excel?draft.records:draft.text).trim();
  }
  function score(label){
    const value=String(label||'').trim().toLowerCase();
    if(/编号|时间|日期|分类|类型|数量|次数|回复|答复|答案|状态|渠道|姓名/.test(value))return 0;
    if(/^(咨询内容|买家原话|客户问题|买家问题|问题描述|咨询问题|question|customer question)$/.test(value))return 4;
    if(/原话|咨询内容|提问|问题|question|inquiry/.test(value))return 3;
    return /咨询|反馈内容|留言|消息内容/.test(value)?2:0;
  }
  async function read(selected){
    const token=++revision;
    draft.records='';draft.status=selected?'正在读取 Excel…':'';render();
    if(!selected)return;
    try{
      const book=await openSheet(selected);
      let best=0, records=[];
      for(const sheet of book.sheets){
        const rows=await book.rows(sheet);
        for(const [key,label] of Object.entries(rows[0]||{})){
          const weight=score(label);
          if(!weight)continue;
          const rank=weight*10+Number(/客服|咨询|买家/.test(sheet.name));
          if(rank<=best)continue;
          const lines=rows.slice(1).map(row=>String(row[key]??'').trim().replace(/\s+/g,' ')).filter(Boolean);
          if(lines.length){best=rank;records=lines}
        }
      }
      if(token!==revision||!file.isConnected)return;
      draft.records=records.join('\n');
      draft.status=records.length?'已读取 '+records.length+' 条咨询记录。':'未识别到咨询内容列，可切换到「粘贴文本」。';
    }catch(err){
      if(token!==revision||!file.isConnected)return;
      draft.status='读取失败，可重新选文件或切换到「粘贴文本」。';
    }
    render();
  }
  mode.onchange=()=>{draft.mode=mode.value;render()};
  input.value=draft.text;
  input.oninput=()=>{draft.text=input.value;render()};
  file.onchange=()=>{draft.file=file.files[0]||null;read(draft.file)};
  submit.onclick=()=>{
    const questions=(draft.mode==='excel'?draft.records:draft.text).trim();
    if(questions&&!busy)post({op:'revise',agentBatch:true,newBatch:true,questions});
  };
  if(draft.file){
    const transfer=new DataTransfer();transfer.items.add(draft.file);file.files=transfer.files;
    if(!draft.records){read(draft.file);return}
  }
  render();
}
const topicRules=[
  {words:/电脑|笔记本|机型|英寸/,anchor:/隔层|电脑仓|适配/,action:'在收纳说明旁补充设备适配信息'},
  {words:/尺码|衣长|袖长|上身|宽松/,anchor:/尺码|衣长|试穿/,action:'在尺码或试穿图旁补充选码说明'},
  {words:/材质|成分|内衬|起球/,anchor:/面料|成分|材质/,action:'在面料说明旁补充已核实的材质信息'},
  {words:/重量|容量|尺寸|多重|厚度/,anchor:/重量|容量|尺寸|规格/,action:'在规格表旁补充对应参数'}
];
function domesticRefs(list){
 const domains={'淘宝／天猫':['taobao.com','tmall.com'],'京东':['jd.com'],'抖音电商':['jinritemai.com','douyin.com'],'小红书':['xiaohongshu.com']};
 return (list||[]).filter(r=>{try{const u=new URL(r.url);return u.protocol==='https:'&&domains[run.platform||'淘宝／天猫']?.some(d=>u.hostname===d||u.hostname.endsWith('.'+d))}catch{return false}});
}
async function readScreenText(url){
 if(!window.TextDetector)return [];
 try{
  const image=new Image();image.src=url;await image.decode();
  const lines=await new TextDetector().detect(image);
  return lines.filter(x=>x.boundingBox&&x.rawValue).slice(0,300).map(x=>({text:x.rawValue.slice(0,150),y:Math.max(1,Math.min(96,100*x.boundingBox.y/image.naturalHeight))}));
 }catch{return []}
}
function locationNotes(container){
 const qs=run.focus||[],notes=run.mode==='model'?(run.groups?.[0]||[]).filter(item=>qs.includes(item.q)).map(item=>({action:item.q,eid:item.eid})):topicRules.filter(rule=>qs.some(q=>rule.words.test(q)));
 if(!notes.length&&(run.originalArt||run.cleanSegments)&&qs.length)notes.push({action:qs[0]});
 if(!notes.length)return;
 const card=document.createElement('section');card.className='evidence-card';card.innerHTML='<h3>修改建议与位置</h3>';container.append(card);
 let placing=null;
 const anchors=[...$('preview').querySelectorAll('[data-sheet]')];
 const images=anchors.map(sheet=>sheet.querySelector('[data-slice] img'));
 const sampleTarget=run.originalImages?null:$('preview').querySelector('.note');
 const key='kk-pins:'+JSON.stringify([run.id||run.name,run.originalImages?.map(url=>[url.length,url.slice(-48)]),qs]);
 let saved={};try{saved=JSON.parse(localStorage.getItem(key))||{}}catch{}
 let positions=[];
 const exportBtn=document.createElement('button');
 if(images.length){
  exportBtn.textContent='保存带编号的原页';card.append(exportBtn);
  exportBtn.onclick=async()=>{
   try{
    await Promise.all(images.map(img=>img.decode()));
    const ratios=images.map(img=>img.naturalHeight/img.naturalWidth);
    const sum=ratios.reduce((a,b)=>a+b,0);
    const width=Math.floor(Math.min(1080,Math.sqrt(16000000/sum),24000/sum));
    if(width<1)throw Error();
    const heights=ratios.map(r=>Math.max(1,Math.round(r*width)));
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=heights.reduce((a,b)=>a+b,0);
    const ctx=canvas.getContext('2d');let top=0;
    images.forEach((img,page)=>{
     const h=heights[page];ctx.drawImage(img,0,top,width,h);
     positions.forEach((loc,i)=>{
      if(loc?.page!==page)return;
      const radius=Math.max(6,width*.017);
      const x=Math.max(radius,Math.min(width-radius,width*(loc.x??4)/100)),y=top+Math.max(radius,Math.min(h-radius,h*loc.y/100));
      ctx.fillStyle='#163d60';ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='white';ctx.font='bold '+Math.round(radius*1.2)+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(i+1,x,y);
     });top+=h;
    });
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error();
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='商品原页-修改位置.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
   }catch{exportBtn.textContent='图片导出失败，点此重试'}
  };
 }
 function mark(){
  $('preview').querySelectorAll('.location-pin').forEach(el=>el.remove());
  notes.forEach((rule,i)=>{
   const n=i+1,row=card.querySelector('[data-note="'+n+'"]');
   let loc=(run.originalArt&&n===1&&run.noteAnchor)||saved[n];
   if(!loc && anchors.length){
    (run.screenText||[]).some((lines,page)=>{const hit=lines.find(line=>rule.eid?line.eid===rule.eid:rule.anchor?.test(line.text));if(hit){loc={page,y:hit.y};return true}return false});
   }
   positions[i]=loc;exportBtn.disabled=notes.some((_,j)=>!positions[j]);const target=anchors.length?anchors[loc?.page]:sampleTarget;
   row.querySelector('small').textContent=target?(anchors.length?'第 '+((run.cleanSegments?.[loc.page]?.source??loc.page)+1)+' 张截图 · '+(saved[n]?'手动标注':'识别到相关文字，请核对'):'样例 · 选购说明'):'待定位，点按钮后在右侧原图上选位置';
   const pin=document.createElement('span');pin.className='location-pin';pin.textContent=n;
   if(target){
    const y=loc?.y??3;
    const note=target.querySelector('[data-target=current]');
    const part=[...target.querySelectorAll('[data-slice]')].find(p=>y>=+p.dataset.from && y<=+p.dataset.to);
    const atNote=note && Math.abs(y-revisionAnchor().y)<0.001;
    const holder=atNote?note:(part||target);
    holder.style.position='relative';
    pin.style.top=(atNote?0:part?100*(y-part.dataset.from)/(part.dataset.to-part.dataset.from):y)+'%';
    pin.style.left=(loc?.x??4)+'%';holder.append(pin);
   }
   const view = row.querySelector('[data-view-pin]');
   view.hidden = !target;
   view.textContent = '查看原图标注 ' + n;
   const showPin = () => {
    if (target) pin.scrollIntoView({block:'center',behavior:'smooth'});
   };
   view.onclick = showPin;
   row.querySelector('b').onclick = showPin;
   const move = row.querySelector('[data-place-pin]');
   if (move) move.textContent = target ? '调整标注位置' : '添加标注';
  });
 }
 notes.forEach((rule,i)=>{
  const row=document.createElement('div');row.dataset.note=i+1;
  row.innerHTML='<b>'+ (i+1)+' · '+esc(rule.action)+'</b><small></small>';card.append(row);
  const view = document.createElement('button');
  view.type = 'button';
  view.dataset.viewPin = '';
  row.append(view);
  if(anchors.length){const btn=document.createElement('button');btn.type='button';btn.dataset.placePin='';btn.className='quiet';row.append(btn);
   btn.onclick=()=>{if(run.originalArt&&run.versions.at(-1).blocks[3][1]&&i===0){openPositionEditor();return}placing=i+1;row.querySelector('small').textContent='请点击右侧原图上的对应位置';anchors.forEach(a=>a.style.cursor='crosshair')}}
 });
 anchors.forEach((a,page)=>a.onclick=e=>{if(!placing)return;const slice=e.target.closest('[data-slice]');
 if(!slice)return;
 const rect=slice.getBoundingClientRect();
 const sourceY=+slice.dataset.from+(e.clientY-rect.top)/rect.height*(slice.dataset.to-slice.dataset.from);
 saved[placing]={page,x:Math.min(94,Math.max(1,100*(e.clientX-rect.left)/rect.width)),y:Math.min(100,Math.max(0,sourceY))};try{localStorage.setItem(key,JSON.stringify(saved))}catch{}placing=null;draw()});
 mark();
}
function note(){const model=$('mode').value==='model';$('modeNote').textContent=model?(configured?'真实模式会将本款图片、资料和咨询发送给 OpenAI。':'未检测到 OPENAI_API_KEY。设置后重启工作台。'):'内置参考页快照与样例参数；样例执行器使用规则。';$('image').hidden=$('sku').value!=='upload';$('sample').hidden=!$('image').hidden;if(!selectingSource && area!=='revise' && $('image').hidden)$('sample').src='runtime/assets/'+$('sku').value+'-base.webp';const image=$('empty').querySelector('img');image.hidden=!$('image').hidden;if($('sample').hasAttribute('src'))image.src=$('sample').src}
$('sku').onchange=()=>{if($('sku').value==='upload')$('mode').value='model';note()};$('mode').onchange=note;
async function post(body){if(busy)return;busy=true;operation=body.op;layout();$('setupNotice').textContent=choosing?'正在分析商品资料并生成页面…':'';$('message').textContent='执行中，请稍候…';document.querySelectorAll('button:not(dialog button)').forEach(b=>b.disabled=true);
const stop=['revise','resume'].includes(body.op)?watchGround(body):null;
try{const r=await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,id:run?.id,revision:run?.revision})});const data=await r.json();if(!r.ok)throw Error(data.error);if(stop)await stop.finish(data);run=restoredView(data);if(body.op==='start'){active='review';}try{rememberCurrent(run)}catch{}$('message').textContent=run.trace.at(-1)?.result||'已保存';afterAction(body);draw();if(body.op==='import'&&run.restoreRequired)queueMicrotask(openRestorer)}catch(e){if(body.op==='restore_version'&&$('historyError'))$('historyError').textContent=e.message;if(stop)draw();if(document.querySelector('.desk.pair-review'))$('exportStatus').textContent=e.message;$('sourceStatus').textContent=e.message;$('message').hidden=false;$('message').textContent=e.message;$('setupNotice').textContent=e.message}finally{stop?.();busy=false;operation='';layout();document.querySelectorAll('button:not(dialog button)').forEach(b=>b.disabled=false);gate();if(selectingSource)$('confirmSource').disabled=!sourceImages.length}}
function needsNotePosition(){
 return Boolean(run?.versions.at(-1).blocks[3][1]&&((run.originalArt||run.cleanSegments)&&revisionAnchor().page<0));
}
function hasReadyIssues(){return !!((run?.issueTasks?.length || run?.localReady) && run?.proposalBase)}
function exportAvailable(){
 return !!run && run.approval===run.versions.at(-1).n && (!run.pending||hasReadyIssues()) && !run.restoreRequired && !needsNotePosition();
}
function gate(){
 const needsPosition=needsNotePosition();
 const a=$('approve');if(a){a.disabled=(!!run.pending&&!hasReadyIssues())||needsPosition;a.title=needsPosition?'请先在底图上添加标注位置':''}
}
function readImage(file){return new Promise((ok,no)=>{const r=new FileReader;r.onload=()=>ok(r.result);r.onerror=no;r.readAsDataURL(file)})}
$('new').onsubmit=async e=>{e.preventDefault();if(busy)return;let image='';if($('sku').value==='upload'){const f=$('image').files[0];if(!f||f.size>6000000){$('message').textContent='请选择小于 6 MB 的商品图';return}image=await readImage(f)}await post({op:'start',sku:$('sku').value,mode:$('mode').value,goal:$('goal').value,facts:$('facts').value,image})};

function revisionAnchor(){
 if(run.originalArt&&run.noteAnchor)return run.noteAnchor;
 const focus=run.focus||[], first=(run.groups?.[0]||[]).find(item=>focus.includes(item.q));
 const key='kk-pins:'+JSON.stringify([run.id||run.name,run.originalImages.map(url=>[url.length,url.slice(-48)]),focus]);
 try{
  const loc=JSON.parse(localStorage.getItem(key))?.[1];
  if(loc && Number.isInteger(loc.page) && loc.page>=0 && loc.page<run.originalImages.length && Number.isFinite(loc.y))
   return {page:loc.page,y:Math.max(0,Math.min(100,loc.y))};
 }catch{}
 for(const [page,lines] of (run.screenText||[]).entries()){
  const hit=lines.find(line=>first?.eid && first.eid===line.eid);
  if(hit && Number.isFinite(hit.y))return {page,y:Math.max(0,Math.min(100,hit.y))};
 }
 return {page:Math.max(0,run.originalImages.length-1),y:100};
}
function notePage(){return revisionAnchor().page}
function artworkVersion(blocks){
 return run.versions.find(v=>v.blocks===blocks)||run.versions.at(-1);
}
function artworkNotes(blocks){
 const v=artworkVersion(blocks),latest=v===run.versions.at(-1);
 const notes=(v.otherNotes||[]).map((note,index)=>({...note,index}));
 if(blocks[3][1]){
  const pos=v.noteAnchor||(latest?revisionAnchor():null);
  notes.push({block:blocks[3],page:pos?.page??-1,y:pos?.y??0,index:'current'});
 }
 return notes.sort((a,b)=>a.page-b.page||a.y-b.y);
}
async function styleArtwork(root,blocks){
 const v=artworkVersion(blocks),style=v.noteStyle||run.noteStyle||{};
 const notes=artworkNotes(blocks);
 const elements=root.querySelectorAll('[data-art-note]');
 const family=await resolveFace(style);
 elements.forEach(el=>{
  const note=notes[Number(el.dataset.artNote)];
  if(!note)return;
  const c=noteCanvas(note.block,style,family);
  c.style.cssText='display:block;width:100%;height:auto';
  c.setAttribute('aria-label',note.block.join(' '));
  el.style.padding='0';el.replaceChildren(c);
 });
}
function originalLayout(blocks){
 const anchor=revisionAnchor(), note=blocks[3];
 function slice(url,i,from,to){
  if(from>=to)return '';
  const portion=(to-from)/100;
  return '<div data-slice data-from="'+from+'" data-to="'+to+'" style="position:relative;overflow:hidden">'+
   '<img alt="原页截图 '+(i+1)+'" onload="this.parentElement.style.aspectRatio=this.naturalWidth/(this.naturalHeight*'+portion+');this.style.position=' + "&quot;absolute&quot;" + ';this.style.top=0" src="'+url+
   '" style="display:block;width:100%;transform:translateY(-'+from+'%);pointer-events:none"></div>';
 }
 return '<article class="original-pages">'+run.originalImages.map((url,i)=>{
  let content='',top=0;
  artworkNotes(blocks).forEach((note,index)=>{
   if(note.page!==i)return;
   content+=slice(url,i,top,note.y)+'<section class="note" data-art-note="'+index+'" data-target="'+note.index+'" style="position:relative;margin:0;background:white;color:#20212a;padding:2% 4%;white-space:pre-wrap"><h3>'+esc(note.block[0])+'</h3><p>'+esc(note.block[1])+'</p></section>';
   top=note.y;
  });
  content+=slice(url,i,top,100);
  return '<div data-sheet class="pin-target">'+content+'</div>';
 }).join('')+'</article>';
}
function reviewPlacement(){
 return restoreButton('调整说明位置',()=>openPositionEditor('current'));
}
function openPositionEditor(target){
 if(run.pending){alert('请先完成左侧的实测资料核对。');return}
 const d=restoreModal('选择说明的插入位置');
 const blocks=run.versions.at(-1).blocks;
 d.insertAdjacentHTML('beforeend','<p>在原图上点击一处横向留白，说明将插在该处。</p><div class="place-grid"><div class="place-images"></div><div><label>标题<input maxlength="180"></label><label>买家可见的说明<textarea maxlength="5000"></textarea></label><p role="status"></p></div></div>');
 const list=d.querySelector('.place-images'),panel=list.nextElementSibling;
 const title=panel.querySelector('input'),body=panel.querySelector('textarea'),msg=panel.querySelector('p');
 title.value=blocks[3][1]?blocks[3][0]:'';body.value=blocks[3][1];
 let pos=run.noteAnchor||(revisionAnchor().page>=0?revisionAnchor():null);
 const chooser=document.createElement('select'),which=document.createElement('label');
 which.append('要修改的说明',chooser);panel.prepend(which);
 const all=artworkNotes(blocks);
 chooser.add(new Option('新增一处说明','new'));
 all.forEach(note=>chooser.add(new Option(note.block[0],String(note.index))));
 chooser.value=blocks[3][1]?'current':'new';
 chooser.onchange=()=>{
  const note=all.find(n=>String(n.index)===chooser.value);
  title.value=note?.block[0]||'';body.value=note?.block[1]||'';
  pos=null;line.remove();msg.textContent='';
  if(note&&note.page>=0){locate(note.page,note.y);line.scrollIntoView({block:'center'})}
 };
 const line=document.createElement('i');line.className='place-line';
 function locate(page,y){
  pos={page,y};list.children[page].append(line);line.style.top=y+'%';
  msg.textContent='第 '+(page+1)+' 张 · 距顶部 '+y.toFixed(1)+'%';
 }
 run.originalImages.forEach((src,page)=>{
  const row=document.createElement('div'),img=new Image();row.append(img);img.src=src;img.alt='第 '+(page+1)+' 张原图';list.append(row);
  row.onclick=e=>{const box=row.getBoundingClientRect();locate(page,Math.min(100,Math.max(0,100*(e.clientY-box.top)/box.height)))};
 });
 if(pos){locate(pos.page,pos.y);list.children[pos.page].querySelector('img').decode().then(()=>line.scrollIntoView({block:'center'})).catch(()=>{})}
 if(typeof target==='string'&&all.some(n=>String(n.index)===target)){chooser.value=target;chooser.onchange()}
 const save=restoreButton('预览修订稿',async()=>{
  if(chooser.value==='new'&&blocks[3][1]&&!run.noteAnchor){msg.textContent='请先选中上一条说明并保存其位置。';return}
  if(!pos||!title.value.trim()||!body.value.trim()){msg.textContent='请点选插入位置，并填写标题和说明。';return}
  save.disabled=true;
  try{await restoreChange('positioned_edit',{...pos,title:title.value,text:body.value,target:/^\d+$/.test(chooser.value)?Number(chooser.value):chooser.value});afterAction({op:'positioned_edit'});d.close();draw();document.querySelector('#preview [data-target=current]')?.scrollIntoView({block:'center'})}
  catch(err){msg.textContent=err.message}finally{save.disabled=false}
 });
 panel.append(actionRow(save,restoreButton('取消',()=>d.close())));
}
function actionRow(...buttons){
 const row=document.createElement('div');
 row.className='action-row';
 row.append(...buttons);
 return row;
}
function groupPanelActions(panel){
 let button=panel.firstElementChild;
 while(button){
  const next=button.nextElementSibling;
  if(button.tagName==='BUTTON'&&next?.tagName==='BUTTON'){
   const row=actionRow();
   panel.insertBefore(row,button);
   while(button?.tagName==='BUTTON'){
    const following=button.nextElementSibling;
    row.append(button);
    button=following;
   }
  }else button=next;
 }
}
function showOverview(){
 const dialog=document.createElement('dialog');
 dialog.style.cssText='width:min(94vw,1150px);max-height:90vh;overflow:auto;padding:20px;border:0;border-radius:12px';
 dialog.setAttribute('aria-label','整页总览');
 const close=document.createElement('button');close.textContent='关闭总览';close.onclick=()=>dialog.close();close.className='quiet';const controls=actionRow(close);dialog.append(controls);
 const grid=document.createElement('div');
 grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px;margin-top:12px';
 const pages=[...$('preview').querySelectorAll('[data-sheet]')];
 pages.forEach((page,i)=>{
  const btn=document.createElement('button');btn.className='quiet';
  const img=document.createElement('img');img.src=run.originalImages[i];img.alt='';img.style.cssText='display:block;width:100%;height:min(21vh,190px);object-fit:contain';
  btn.append(img,'第 '+(i+1)+' 张');
  if(i===notePage() && run.versions.at(-1).blocks[3][1])btn.append(' · 含修订');
  btn.onclick=()=>{dialog.close();page.scrollIntoView({block:'start'})};grid.append(btn);
 });
 if(run.cleanSegments||run.originalArt){
  const fit=document.createElement('div');
  const latest=(active==='materials'?run.versions[0]:run.versions.at(-1)).blocks;
  const reduced=document.createElement('div');reduced.innerHTML=originalLayout(latest);
  reduced.style.cssText='margin:auto;width:min(420px,80vw)';
  fit.append(reduced);
  styleArtwork(reduced,latest).catch(()=>{});
  const toggle=restoreButton('连续长图',()=>{fit.hidden=!fit.hidden;grid.hidden=!fit.hidden;grid.style.display=grid.hidden?'none':'grid';toggle.textContent=fit.hidden?'连续长图':'分段缩略图'});
  fit.hidden=true;controls.prepend(toggle);dialog.append(fit);
 }
 dialog.append(grid);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
}
async function exportOriginal(blocks){
 const notes=artworkNotes(blocks);
 if(notes.some(n=>n.page<0))throw Error('请先为修订说明选择插入位置');
 const pages=await Promise.all(run.originalImages.map(restoreImage));
 const version=artworkVersion(blocks),style=version.noteStyle||run.noteStyle||{};
 const family=await resolveFace(style);
 const canvases=notes.map(n=>noteCanvas(n.block,style,family));
 let w=Math.min(run.originalArt?1600:1080,...pages.map(p=>p.naturalWidth));
 const scaled=el=>Math.max(1,Math.round(w*el.height/el.width));
 const height=()=>[...pages,...canvases].reduce((sum,el)=>sum+scaled(el),0);
 while(w>=100&&(height()>30000||w*height()>(run.originalArt?32000000:16000000)))w=Math.floor(w*.9);
 if(w<100)throw Error('图片过长');
 const total=height(),canvas=document.createElement('canvas');
 canvas.width=w;canvas.height=total;
 const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,w,total);
 let y=0;
 pages.forEach((img,page)=>{
  let start=0;
  function drawUntil(end){
   const h=Math.round(end*scaled(img)/img.height)-Math.round(start*scaled(img)/img.height);
   if(h>0)ctx.drawImage(img,0,start,img.width,end-start,0,y,w,h);
   y+=h;start=end;
  }
  notes.forEach((n,i)=>{
   if(n.page!==page)return;
   drawUntil(Math.round(n.y*img.height/100));
   const h=scaled(canvases[i]);ctx.drawImage(canvases[i],0,y,w,h);y+=h;
  });
  drawUntil(img.height);
 });
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error();
 const url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=run.name+'-修订版.png';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
 $('exportStatus').textContent='已生成修订长图 · '+w+' × '+total;
}

function page(b){if(run.originalImages)return originalLayout(b);if(run.originalImages){return '<article class="original-pages">'+run.originalImages.map((url,i)=>'<img style="display:block;width:100%" src="'+url+'" alt="原页截图 '+(i+1)+'">').join('')+(b[3][1]?'<section class="note"><h3>'+esc(b[3][0])+'</h3><p>'+esc(b[3][1])+'</p></section>':'')+'</article>'}const specs=b[2][1].split('\n').map(line=>{const [k,...v]=line.split(/[：｜]/);return '<div><dt>'+esc(k)+'</dt><dd>'+esc(v.join('：'))+'</dd></div>'}).join('');return '<article class="product"><div class="shopbar"><b class="wordmark">Fieldform</b><span>商品详情</span></div><div class="cover"><img src="'+run.hero+'" alt="商品主视觉"><div class="shade"></div><div class="copy"><h2>'+esc(b[0][0])+'</h2><p>'+esc(b[0][1])+'</p></div></div><section class="feature"><div class="detailimg"><img src="'+run.image+'" alt="商品原图"></div><div><h3>'+esc(b[1][0])+'</h3><p class="bodycopy">'+esc(b[1][1])+'</p></div></section><section class="spec"><h3>'+esc(b[2][0])+'</h3><dl>'+specs+'</dl></section><section class="note"><h3>'+esc(b[3][0])+'</h3><p class="bodycopy">'+esc(b[3][1])+'</p></section></article>'}
let editTarget='current';
let returnToChange=null;
let active='review',section=0; const savedInputs={}; let pasted='',supplement='';
async function suggestName(url, fileName, ticket){
  let suggestion=fileName.replace(/\.[^.]+$/,'').slice(0,120);
  if(/^(截图|屏幕截图|screenshot|image|img|微信图片|\d+)(?:[ _.-]|\d|$)/i.test(suggestion))suggestion='';
  if(window.TextDetector){
    try{
      const image=new Image();image.src=url;await image.decode();
      const lines=await new TextDetector().detect(image);
      const titled=lines.map(x=>x.rawValue.trim().match(/^(?:商品名称|商品名|品名)[：:]\s*(.{2,120})$/)).find(Boolean);
      if(titled)suggestion=titled[1];
    }catch{}
  }
  if(ticket===fileSelection&&!$('sourceName').value.trim()){$('sourceName').value=suggestion;updateSourceSwitch()}
}
let importing=true, selectingSource=true, sourceImages=[], screenText=[], fileSelection=0;
function openSource(){
  $('refFiles').value='';
  selectedPages.length=0;fileSelection++;$('sourceFacts').value='';$('sourceName').value='';$('sourceStatus').textContent='';renderPages();selectingSource=true;area='revise';layout();
}
const selectedPages=[];
let pickerQueue=Promise.resolve(), pendingBatches=0;
const picker=$('sourceFiles');
function updateRefs(){const show=$('sourceKind').value==='original';$('refLabel').hidden=!show;if(!show)$('refFiles').value=''}
$('liveImport').onchange=updateRefs;
function updateSourceHint(){updateRefs();picker.parentElement.nextElementSibling.textContent=$('sourceKind').value==='original'?'支持一张长图，或按文件名数字排序的子图。最多 30 张，单张 6 MB，合计 18 MB。':'可以分次添加，也可以一次多选。最多 12 张，超过 5 MB 时会尝试压缩。'}
$('sourceKind').onchange=()=>{selectedPages.length=0;fileSelection++;renderPages();updateSourceHint()};updateSourceHint();
function viewSourceFile(file){
  const dialog=document.createElement('dialog');
  dialog.className='source-image-viewer';
  dialog.setAttribute('aria-label',file.name);
  const bar=document.createElement('div');
  const title=document.createElement('strong');
  title.textContent=file.name;
  const close=document.createElement('button');
  close.type='button';
  close.className='quiet';
  close.textContent='关闭';
  close.onclick=()=>dialog.close();
  bar.append(title,close);
  const viewport=document.createElement('div');
  viewport.className='source-image-scroll';
  viewport.tabIndex=0;
  const full=new Image();
  const url=URL.createObjectURL(file);
  full.alt=file.name;
  full.src=url;
  viewport.append(full);
  dialog.append(bar,viewport);
  dialog.onclose=()=>{URL.revokeObjectURL(url);dialog.remove()};
  document.body.append(dialog);
  dialog.showModal();
}
function hasExampleArt(){
  return selectedPages.some(page=>page.file===demoFile);
}
function updateSourceSwitch(){
  if(!selectingSource)return;
  const selected=selectedPages.length>0;
  $('productTools').hidden=!selected;
  $('switch').hidden=!selected;
  $('switch').disabled=busy||pendingBatches>0;
  $('context').textContent=selected?($('sourceName').value.trim()||selectedPages[0].file.name):'';
}
$('sourceName').addEventListener('input',updateSourceSwitch);
function renderPages(){
  updateSourceSwitch();
  $('liveChoice').hidden=!configured||hasExampleArt();
  if(typeof DataTransfer==='function'){
    const selection=new DataTransfer();
    for(const page of selectedPages)selection.items.add(page.file);
    picker.files=selection.files;
  }
  sourceImages=selectedPages.map(p=>p.url);
  screenText=selectedPages.map(p=>p.lines);
  const preview=$('sourcePreview');
  preview.replaceChildren();
  $('confirmSource').disabled=!sourceImages.length||pendingBatches>0;
  if(!selectedPages.length){preview.textContent='上传后在此核对原始页面和截图顺序';return}
  const grid=document.createElement('div');
  grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fill,minmax(min(155px,100%),1fr));gap:12px;text-align:left';
  preview.append(grid);
  selectedPages.forEach((page,i)=>{
    const figure=document.createElement('figure'), caption=document.createElement('figcaption');
    const img=new Image();img.src=page.thumbnail||page.url;img.alt='第 '+(i+1)+' 张截图';
    img.style.cssText='height:180px;object-fit:contain;background:#f6f6f8';
    caption.textContent=(i+1)+' / '+selectedPages.length+' · '+page.file.name;
    const remove=document.createElement('button');remove.className='quiet';remove.textContent='移除';remove.disabled=!!pendingBatches;
    remove.onclick=()=>{selectedPages.splice(i,1);renderPages();$('sourceStatus').textContent='已选择 '+selectedPages.length+' 张截图。'};
    const open=document.createElement('button');
    open.type='button';
    open.className='source-image-open';
    open.title='查看原图';
    open.setAttribute('aria-label','查看原图：'+page.file.name);
    open.setAttribute('aria-haspopup','dialog');
    open.onclick=()=>viewSourceFile(page.file);
    open.append(img);
    figure.append(open,caption,remove);grid.append(figure);
  });
}
async function preparePage(file,compact){
  const url=await readImage(file), image=new Image();image.src=url;await image.decode();
  if(!compact||file.size<=400000)return {file,url,size:file.size,lines:[]};
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,1600/image.naturalWidth,10000/image.naturalHeight);
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  for(const quality of [.91,.81,.7]){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob&&blob.size<file.size&&(blob.size<=400000||quality===.7))return {file,url:await readImage(blob),size:blob.size,lines:[]};
  }
  return {file,url,size:file.size,lines:[]};
}
async function appendPages(files){
  const all=selectedPages.map(p=>p.file), fresh=[];
  for(const f of files){
    if(all.some(a=>a.name===f.name&&a.size===f.size&&a.lastModified===f.lastModified))continue;
    if(!['image/jpeg','image/png','image/webp'].includes(f.type))throw Error(f.name+' 格式不支持，请使用 PNG、JPG 或 WebP。');
    all.push(f);fresh.push(f);
  }
  if(!fresh.length)return '这些截图已经添加过了。';
  const original=$('sourceKind').value==='original';
  if(original)all.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
  if(all.length>(original?30:12))throw Error('本次添加后共 '+all.length+' 张，超过本模式上限。已保留原选择，请减少本批张数。');
  if(original&&all.some(f=>f.size>6000000))throw Error('单张原图请使用 6 MB 以内的 JPG 或分段原图。');
  const compact=!original&&selectedPages.reduce((n,p)=>n+p.size,0)+fresh.reduce((n,f)=>n+f.size,0)>5000000;
  const next=[];
  for(const f of all){
    const old=selectedPages.find(p=>p.file===f);
    next.push(old&&(!compact||old.size<=400000)?old:await preparePage(f,compact));
  }
  if(original&&next.reduce((n,p)=>n+p.size,0)>18000000)throw Error('原始素材合计上限为 18 MB。');
  if(!original&&next.reduce((n,p)=>n+p.size,0)>5000000)throw Error('压缩后仍超过 5 MB。已保留原选择，请减少本批张数。');
  const first=!selectedPages.length;
  selectedPages.splice(0,selectedPages.length,...next);
  renderPages();
  if(first)void suggestName(next[0].url,next[0].file.name,++fileSelection);
  return '已选择 '+next.length+' 张截图，可继续添加。';
}
picker.onchange=e=>{
  const files=Array.from(e.target.files);e.target.value='';
  if(!files.length)return;
  pendingBatches++;renderPages();$('sourceStatus').textContent='正在读取截图…';
  pickerQueue=pickerQueue.then(async()=>{
    try{$('sourceStatus').textContent=await appendPages(files)}
    catch(err){$('sourceStatus').textContent=err.message||'读取失败，已保留原选择。'}
    finally{pendingBatches--;renderPages()}
  });
};
async function readingTiles(pages){
 const tiles=[];
 for(const [page,src] of pages.entries()){
  const img=await restoreImage(src);
  if(img.height<=img.width*4)continue;
  const step=Math.min(2200,img.width*2);
  for(let y=0;y<img.height;y+=step){
   const top=Math.max(0,y-(y?64:0)),height=Math.min(img.height,y+step)-top;
   const canvas=document.createElement('canvas');canvas.width=Math.min(900,img.width);
   canvas.height=Math.max(1,Math.round(height*canvas.width/img.width));
   canvas.getContext('2d').drawImage(img,0,top,img.width,height,0,0,canvas.width,canvas.height);
   tiles.push({page,top:100*top/img.height,bottom:100*(top+height)/img.height,image:canvas.toDataURL('image/jpeg',.78)});
  }
 }
 return tiles;
}
function chooseOnlineImport(){
  const dialog=document.createElement('dialog');
  dialog.className='model-choice';
  dialog.setAttribute('aria-labelledby','modelChoiceTitle');
  dialog.innerHTML=`<form method="dialog">
    <h2 id="modelChoiceTitle">用哪种方式核对这款商品？</h2>
    <h3>用真实模型读图和核对</h3>
    <p>下载项目并解压，在项目文件夹打开终端，运行下面的命令。按提示输入自己的 OpenAI API Key，再在本地页面上传商品。模型费用由该 Key 承担。</p>
    <pre><code>python3 runtime/app.py --live</code></pre>
    <a class="model-download" href="https://github.com/fandelll/kuankuan-demo/archive/refs/heads/main.zip">下载本地项目 ZIP</a>
    <h3>在网页上试用</h3>
    <p>保留刚选的素材，用本地规则整理咨询和生成修订，免 Key。陌生商品的识别能力有限。</p>
    <div class="actions"><button value="rules">继续使用本地规则</button><button class="quiet" value="back" autofocus>返回</button></div>
  </form>`;
  document.body.append(dialog);
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{
      const accepted=dialog.returnValue==='rules';
      dialog.remove();
      resolve(accepted);
    },{once:true});
    dialog.showModal();
  });
}
$('confirmSource').onclick=async()=>{
  if(pendingBatches||busy)return;
  const pages=selectedPages.slice();
  if(!hasExampleArt() && !(await chooseOnlineImport()))return;
  const useModel=!hasExampleArt()&&configured&&$('liveImport').checked;
  if(!useModel&&!hasExampleArt()){
    picker.disabled=true;$('confirmSource').disabled=true;
    try{screenText=await Promise.all(pages.map(p=>readScreenText(p.url)))}
    finally{picker.disabled=false}
    if(pages.length!==selectedPages.length||pages.some((p,i)=>p!==selectedPages[i])){renderPages();return}
  }
  let references=[];
  if(!$('refLabel').hidden){
   const files=Array.from($('refFiles').files);
   if(files.length>6||files.reduce((sum,f)=>sum+f.size,0)>5000000){$('sourceStatus').textContent='参考截图最多 6 张，合计 5 MB。';return}
   try{references=await Promise.all(files.map(readImage))}catch{$('sourceStatus').textContent='参考截图读取失败，请重新选择。';return}
  }
  let tiles=[];
  if(useModel&&$('sourceKind').value==='original'){
   try{tiles=await readingTiles(sourceImages)}catch(e){$('sourceStatus').textContent='读取长图失败，请重新选择文件。';return}
  }
  $('confirmSource').textContent='正在导入商品原图…';
  const name=$('sourceName').value.trim()||'未命名商品';if(!sourceImages.length){$('sourceStatus').textContent='请选择商品页截图。';return}post({op:'import',example:pages.length===1&&pages[0].file===demoFile?'izzue':null,references,tiles,originalArt:$('sourceKind').value==='original',restore:$('sourceKind').value==='screen',mode:useModel?'model':'sample',name,platform:$('shopPlatform').value,screenText,images:sourceImages,facts:$('sourceFacts').value}).finally(()=>{$('confirmSource').textContent='下一步：导入咨询'})};
const garmentQuestions = [
  '尺码表里 2XL 胸围写着 58 厘米，是平铺量的宽度，还是绕一圈的长度？',
  '这件开衫的面料成分是什么？',
  '我想穿宽松一点，该选哪个码？'
];
const packQuestions = ['14 英寸电脑装得下吗？', '这个包多重？', '我的订单什么时候发货？'];
function sampleKey(item) {
  if (item?.demo === 'izzue') return 'izzue';
  if (item?.sku === 'pack' && item.mode === 'sample') return 'pack';
  return null;
}
function suggestions(item) {
  const key = sampleKey(item);
  return key === 'izzue' ? ["尺码表里 2XL 胸围写着 58 厘米，是平铺量的宽度，还是绕一圈的长度？", "尺码表里 2XL 胸围写着 58 厘米，是平铺量的宽度，还是绕一圈的长度？", "尺码表里 2XL 胸围写着 58 厘米，是平铺量的宽度，还是绕一圈的长度？", "2XL 胸围 58 是单面量的吗？", "2XL 胸围 58 是单面量的吗？", "2XL 的 58 厘米胸宽指平铺还是整圈？", "可以机洗吗？", "洗衣袋需要用吗？", "放洗衣袋洗可以吗？", "该用轻柔程序吗？", "这件开衫怎么洗？", "换季怎么收纳？", "洗完可以叠放吗？", "适合挂起来还是叠放？", "收纳时怎么放？", "这件开衫的面料成分是什么？", "我想穿宽松一点，该选哪个码？", "我的订单发货了吗？"] : key === 'pack' ? packQuestions : [];
}
function rememberSample(item) {
  const key = sampleKey(item);
  if (key) localStorage.setItem('kk-demo-' + key, item.id);
}
async function getSavedRun(id) {
  if (!id) return null;
  const response = await fetch('/api/run/' + encodeURIComponent(id));
  if (response.status === 404) return null;
  if (!response.ok) throw Error('读取商品失败，请刷新重试。');
  return restoredView(await response.json());
}
function showProduct(item) {
  run = item;
  batchCache = null;
  pasted = item.questionsText ?? (item.demo==='izzue'?'':suggestions(item).join('\n'));
  supplement = '';
  section = 0;
  for (const key of Object.keys(savedInputs)) delete savedInputs[key];
  selectingSource = choosing = false;
  importing = true;
  area = 'revise';
  importing = !item.pending && !item.deferredQuestion && !item.proposalBase && !item.approval;
  active = (item.pending || item.deferredQuestion) ? 'ground' : importing ? 'review' : 'check';
  rememberSample(item);
  rememberCurrent(item);
  draw();
}
let demoFile=null;
let samplePage;
function loadSamplePage(){
  if(!samplePage)samplePage=(async()=>{
    const response=await fetch('runtime/assets/izzue-original.jpg');
    if(!response.ok)throw Error('案例原图读取失败，请重试。');
    const file=new File([await response.blob()],'IZZUE-针织开衫-原始详情页.jpg',{type:'image/jpeg'});
    return {file,url:await readImage(file),size:file.size,lines:[],thumbnail:'web/sample-thumb.webp'};
  })().catch(error=>{samplePage=null;throw error});
  return samplePage;
}
let loadingExample=false;
async function prepareSampleImport(){
  if(busy||loadingExample||pendingBatches)return;
  const revision=fileSelection;
  const previousRun=run;
  loadingExample=true;
  tryExample.disabled=true;
  selectingSource=true;
  area='revise';
  layout();
  $('sourceForm').closest('aside')?.scrollTo(0,0);
  $('steps').tabIndex=-1;
  $('steps').focus({preventScroll:true});
  const form=$('sourceForm');
  form.style.scrollMarginTop=($('steps').offsetHeight+12)+'px';
  form.scrollIntoView({block:'start',behavior:'instant'});
  const next=$('confirmSource');
  next.disabled=true;
  next.textContent='正在载入案例原图…';
  $('sourceStatus').textContent=next.textContent;
  window.dispatchEvent(new Event('prepare-review'));
  try{
    const page=await loadSamplePage();
    const file=page.file;
    if(busy||pendingBatches||revision!==fileSelection||run!==previousRun)return;
    fileSelection++;
    demoFile=file;
    $('shopPlatform').value='淘宝／天猫';
    $('sourceKind').value='original';
    $('sourceName').value='IZZUE 针织开衫';
    $('sourceFacts').value=['品牌：i.t · IZZUE','品名：开衫毛衣','面料：99.2% 聚酯纤维、0.8% 氨纶','尺码：M 至 3XL','尺码表：2XL 胸围一栏为 58，原表未注明量法。','以下为模拟商家补充资料','洗护说明：请装入洗衣袋，选择轻柔程序。','收纳说明：晾干后叠放收纳。'].join('\n');
    $('refFiles').value='';
    updateSourceHint();
    selectedPages.splice(0,selectedPages.length,page);
    renderPages();
    $('sourceStatus').textContent='已填入案例素材。此案例在本地生成，不消耗模型 token。';

  }catch(err){$('sourceStatus').textContent=err.message||'案例素材读取失败，请重试。';return}
  finally{loadingExample=false;tryExample.disabled=false;next.textContent='下一步：导入咨询';next.disabled=!sourceImages.length||pendingBatches>0}
  caseStatus.textContent='';
}
const caseMode = false;
$('steps').hidden = false;
$('workNav').style.display = 'none';
const intro = document.querySelector('main > .intro');
intro.classList.add('sample-intro');
const gallery = document.createElement('section');
gallery.id = 'sample-gallery';
gallery.tabIndex = -1;
gallery.setAttribute('aria-labelledby','sample-gallery-title');
gallery.classList.add('size-comparison');
gallery.innerHTML = `<h2 id="sample-gallery-title">IZZUE 开衫 · 尺码表修订对比</h2>
<ul class="demo-points"><li>买家反复问：2XL 的 58 厘米是平铺宽度，还是整圈胸围？</li><li>原表只有数值。商家确认量法后，在对应尺码表下补上一句说明。</li></ul>
<div class="size-pair">
<figure><figcaption>改动前</figcaption><img width="820" height="545" src="web/size-original.webp" alt="原尺码表，2XL 胸围为 58"></figure>
<figure><figcaption>改动后</figcaption><div class="sample-change"><img width="820" height="545" src="web/size-revised.webp" alt="尺码表下新增说明：2XL 平铺胸宽为 58 厘米，从左腋下量至右腋下。"><span aria-hidden="true"></span></div></figure></div>`;
document.querySelector('main').append(gallery);
const caseStatus = document.createElement('p');
caseStatus.setAttribute('role','status');
const previewLink = document.createElement('a');
previewLink.className = 'sample-jump';
previewLink.href = '#sample-gallery';
previewLink.innerHTML = '<span class="sample-thumbs" aria-hidden="true"><img src="data:image/jpeg;base64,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" alt=""></span>查看效果样例<span class="sample-arrow" aria-hidden="true">↓</span>';
intro.append(previewLink);
function jumpTo(element) {
  element.focus({preventScroll:true});
  element.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
previewLink.addEventListener('click',event=>{
  event.preventDefault();
  jumpTo(gallery);
});
const tryExample=$('useSample');
tryExample.textContent='用这组素材试试';
tryExample.className='try-comparison';
tryExample.onclick=prepareSampleImport;
gallery.append(tryExample,caseStatus);
const sampleObserver=new IntersectionObserver(entries=>{
  if(entries.some(entry=>entry.isIntersecting)){
    sampleObserver.disconnect();
    loadSamplePage().catch(()=>{});
  }
});
sampleObserver.observe(gallery);
if((location.hash==='#sample-gallery'||new URLSearchParams(location.search).get('view')==='cases'))requestAnimationFrame(()=>jumpTo(gallery));

async function resumeOwn() {
  try {
    const item = await getSavedRun(localStorage.getItem('kk-last-own'));
    if (!item || sampleKey(item)) {
      localStorage.removeItem('kk-last-own');
      layout();
      return;
    }
    showProduct(item);
  } catch(error) {
    $('sourceStatus').textContent = error.message;
  }
}
function rememberCurrent(item) {
  if (sampleKey(item)) rememberSample(item);
  else localStorage.setItem('kk-last-own',item.id);
}


$('useLast').onclick=resumeOwn;

let area='revise', choosing=true, operation='';
function currentWork(){
 if(selectingSource||choosing||active==='materials'||run?.restoreRequired)return 'source';
 if(active==='versions')return 'versions';
 if(active==='review'&&importing)return 'questions';
 return 'revision';
}
function openWork(key){
 if(busy||pendingBatches)return;
 if(!run){if(key!=='source')$('sourceStatus').textContent='先导入商品资料，即可打开这个模块。';return}
 if(key!=='source'&&run.restoreRequired){selectingSource=false;choosing=false;draw();return}
 selectingSource=false;choosing=false;area='revise';importing=key==='questions';
 if(key==='source')active='materials';
 if(key==='questions')active='review';
 if(key==='versions')active='versions';
 if(key==='revision')active=run.pending?'review':run.proposalBase||run.approval?'check':'revisionHome';
 draw();
}
$('workNav').onclick=e=>{const btn=e.target.closest('[data-work]');if(btn)openWork(btn.dataset.work)};
function renderEvidence(t){
 const evidence=document.createElement('details');evidence.className='work-evidence';
 evidence.innerHTML='<summary>本款依据（'+run.facts.length+' 条）</summary>'+run.facts.map(x=>'<p>'+esc(x)+'</p>').join('');
 t.append(evidence);
}
function renderPeers(t){
 const refs=(run.peerCheck?.sources||[]).filter(r=>r.url?.startsWith('https://'));
 if(!refs.length)return;
 const box=document.createElement('details');
 box.innerHTML='<summary>参考的写法</summary>'+refs.map(r=>'<p>'+esc(r.answerPattern||'')+' <a href="'+esc(r.url)+'" target="_blank" rel="noopener">'+esc(r.title)+'</a></p>').join('');
 t.append(box);
}
function openArtHistory(){
 const d=restoreModal('历史长图'),sel=document.createElement('select'),preview=document.createElement('div'),status=document.createElement('p');
 preview.style.cssText='width:min(480px,95%);margin:auto';
 const versions=run.versions;
 versions.forEach(v=>sel.add(new Option(v.why,v.n)));
 sel.value=versions.at(-1).n;
 const save=restoreButton('导出修订版',async()=>{
  const v=versions[sel.selectedIndex];save.disabled=true;
  try{await exportOriginal(v.blocks);status.textContent='长图已生成'}catch(e){status.textContent=e.message}finally{show()}
 });
 function show(){
  const v=versions[sel.selectedIndex];preview.innerHTML=originalLayout(v.blocks);
  save.disabled=!(v.approved||run.approval===v.n)||artworkNotes(v.blocks).some(n=>n.page<0);
  styleArtwork(preview,v.blocks).catch(e=>status.textContent=e.message);
 }
 sel.onchange=show;
 d.append(sel,actionRow(save,restoreButton('关闭',()=>d.close())),status,preview);show();
}
function renderWorkPanel(t,v){
 t.replaceChildren();
 const title=document.createElement('h2');t.append(title);
 if(active==='materials'){
  title.textContent=run.name;
  const meta=document.createElement('p');meta.textContent=run.platform+' · '+(run.originalImages?.length||1)+' 张商品素材';t.append(meta);
  renderEvidence(t);t.append(restoreButton('进入买家咨询',()=>openWork('questions')),restoreButton('更换商品资料',openSource));
 }else if(active==='revisionHome'){
  title.textContent='详情页修订';renderEvidence(t);renderPeers(t);
  t.append(restoreButton('从买家咨询开始',()=>openWork('questions')));

 }else{
  title.textContent='版本与导出';
  const state=document.createElement('p');state.textContent='当前稿'+(run.approval===v.n?' · 已批准':' · 待批准');t.append(state);
  t.append(restoreButton('查看版本历史',()=>$('history').click()));
  if(v.blocks[3][1]&&run.originalImages&&!run.originalArt)t.append(restoreButton('查看修订位置',()=>{const note=$('preview').querySelector('.note');if(note)note.scrollIntoView({block:'center'});else $('message').textContent='请先在详情页修订中选择插入位置。'}));
  if(run.originalArt){
   t.append(restoreButton('预览历史长图',openArtHistory));
   artworkNotes(v.blocks).forEach((n,index)=>{
    const link=restoreButton(n.block[0]+(n.page<0?' · 待定位':' · 第 '+(n.page+1)+' 张'),()=>{const el=$('preview').querySelector('[data-art-note="'+index+'"]');if(el)el.scrollIntoView({block:'center'});else openPositionEditor()});
    t.append(link);
   });
  }
  if(run.approval===v.n&&!run.pending)t.append(restoreButton('导出修订版',()=>exportPoster(v.blocks)));
  else t.append(restoreButton('去确认修订',()=>{importing=false;active=run.pending?'review':'check';draw()}));
 }
}
function consultationOnly(){
  return !selectingSource&&!choosing&&area==='revise'&&active==='review'&&importing&&!run?.restoreRequired&&operation!=='revise';
}
function layout(){
  const pairReview=!selectingSource&&!choosing&&area==='revise'&&active==='check'&&run?.versions?.length>1;
  document.querySelector('.desk').classList.toggle('pair-review',!!pairReview);
  const onlyRecords=consultationOnly();
  document.querySelector('.desk').classList.toggle('consultation-only',onlyRecords);
  const chat=!selectingSource&&!choosing&&area==='revise'&&(active==='ground'||operation==='revise'||operation==='resume');
  document.querySelector('.desk').classList.toggle('ground-chat',chat);
  $('preview').closest('.canvas').hidden=onlyRecords||chat;
  document.querySelectorAll('#workNav button').forEach(btn=>{if(btn.dataset.work===currentWork())btn.setAttribute('aria-current','page');else btn.removeAttribute('aria-current');btn.disabled=busy});
  $('productTools').hidden=selectingSource;
  $('switch').hidden=selectingSource||choosing;
  $('sourceForm').hidden=!selectingSource;
  $('sourcePreview').hidden=!selectingSource;
  if (caseMode && selectingSource) $('sourcePreview').textContent='选择案例后可预览商品详情页。';
  if(selectingSource){
    for(const id of ['setup','empty','preview','comparison','panel','history'])$(id).hidden=true;
    $('overviewBtn')?.remove();updateSourceSwitch();
    $('canvasTitle').textContent='原始商品详情页';$('canvasTip').textContent='原图预览';$('useLast').hidden=caseMode || !localStorage.getItem('kk-last-own');$('useLast').textContent='继续上次的商品';
    $('steps').innerHTML='<li aria-current="step"><span>1</span>导入原页</li><li><span>2</span>导入咨询</li><li><span>3</span>Agent 核对与执行</li><li><span>4</span>确认修订</li>';return
  }
  const revision=area==='revise';
  const names=area==='poster'?['读取商品素材','排版并导出']:revision?['导入咨询','Agent 核对与执行','确认修订']:['选择商品','分析资料与参考页','生成初稿','编辑与导出'];
  let index=choosing?0:3;
  if(operation==='start')index=1;
  if(revision)index=operation==='revise'||active==='ground'?1:importing?0:run?.pending?1:active==='check'?names.length-1:0;
  if(area==='poster')index=1;
  if(revision && active==='edit')index=names.length-1;
  if(revision && !run?.pending && run?.approval && !importing)index=names.length-1;
  if(revision){names.unshift('导入原页');index++;if(run?.restoreRequired)index=0}
  $('steps').innerHTML=names.map((name,i)=>'<li '+(i===index?'aria-current="step"':i<index?'class="done"':'')+'><span>'+(i<index?'✓':i+1)+'</span>'+name+'</li>').join('');
 $('comparison').hidden=choosing||area!=='revise'||active!=='check'||!(run?.proposalBase||run?.versions?.length>1);
  $('setup').hidden=!choosing||revision;
  if(choosing&&!revision)note();
  $('panel').hidden=choosing;

  $('closeSetup').hidden=!run;
  $('empty').hidden=!choosing||revision;
  $('preview').hidden=choosing||(revision&&active==='check'&&run?.versions?.length>1);
  $('history').hidden=choosing || (run?.versions.length||0)<2;
  $('context').textContent=choosing?'':run.name;
  $('canvasTitle').textContent=pairReview?'修订对照':choosing?'商品预览':'详情页画布';
  $('canvasTip').textContent=pairReview?'':choosing?'当前商品素材':(active==='ground'||operation==='revise')?'核对原图':revision?'当前商品 · 修订预览':'点选模块修改文案';

  document.querySelector('aside nav').hidden=revision||area==='poster';
}
function selectArea(value){
 if(selectingSource)return layout();
  if(value==='revise'&&!run){$('setupNotice').textContent='请先生成这款商品的详情页，再导入咨询。';return}
  area=value;choosing=!run;importing=true;active=value==='poster'?'poster':value==='revise'?'review':'edit';
  if(run)draw();else layout();
}

$('switch').textContent=caseMode?'更换案例':'切换商品';
$('switch').onclick=openSource;
$('closeSetup').onclick=()=>selectArea('revise');
layout();
document.querySelectorAll('[data-tab]').forEach(el=>el.onclick=()=>{active=el.dataset.tab;if(run)draw()});
function afterAction(body){
 if(['start','import'].includes(body.op)){selectingSource=false;importing=true;choosing=false;area='revise';active='review';pasted='';supplement='';section=0;Object.keys(savedInputs).forEach(k=>delete savedInputs[k])}
 if(body.op==='import'){batchCache=null;consultationDraft=null}
 if(body.op==='start'){choosing=false;area='revise';active='review';section=0;for(const k of Object.keys(savedInputs))delete savedInputs[k];pasted='';supplement=''}
 if(body.op==='restore_version'&&$('versions').open)$('versions').close();
 if(['positioned_edit','restore_version'].includes(body.op)){choosing=false;importing=false;area='revise';active='check'}
 if(body.op==='remove_note'){Object.keys(savedInputs).filter(k=>k.startsWith('note:')).forEach(k=>delete savedInputs[k]);active=run.proposalBase?'check':'ground'}
 if(body.op==='discard'){area='revise';active='review'}
 if(body.op==='edit' && area==='revise' && run.proposalBase){
   returnToChange={runId:run.id,target:String(run.originalImages?body.target:body.module)};
 }
 if(body.op==='edit'){delete savedInputs[run.originalImages?'note:'+editTarget:section];active=area==='revise'&&run.proposalBase?'check':'edit'}
 if(body.op==='revise'||body.op==='resume'){importing=false;active=run.pending||run.deferredQuestion||!run.proposalBase?'ground':'check';if(!run.replyFeedback)supplement=''}
}
function historyCard(v,index){
 const current=v.n===run.versions.at(-1).n;
 const older=run.versions[index-1];
 const blocks=v.blocks.filter((block,i)=>!older||JSON.stringify(block)!==JSON.stringify(older.blocks[i]));
 const note=v.blocks[3];
 const lines=(blocks.length?blocks:[note]).filter(block=>block&&block[1]).map(([h,t])=>'<p><b>'+esc(h)+'</b><br>'+esc(t)+'</p>').join('');
 const anchor=v.noteAnchor, style=v.noteStyle;
 const location=anchor?'第 '+(anchor.page+1)+' 张图 · 距顶部 '+Number(anchor.y.toFixed(1))+'%':'';
 const font=style?.size?(style.name||(style.font==='serif'?'宋体风格':'黑体风格'))+' · 字号占图宽 '+style.size+'% · '+style.color:'';
 const heading=index===0?'原始页面':v.why;
 const caption=[current?'当前使用':index===0?'首次保存':'第 '+(index+1)+' 次保存',location].filter(Boolean).join(' · ');
 return '<details class="saved-draft"><summary>'+esc(heading)+'<small>'+esc(caption)+'</small></summary>'+lines+
 (font?'<p>'+esc(font)+'</p>':'')+
 (current?'':'<button type="button" data-history-version="'+v.n+'">恢复到此稿</button>')+'</details>';
}
$('history').onclick=()=>{
 if(!run)return;
 $('versionList').innerHTML=run.versions.map(historyCard).reverse().join('')+'<p id="historyError" role="alert"></p>';
 $('versions').showModal();
};
$('versionList').onclick=event=>{
 const button=event.target.closest('[data-history-version]');
 if(button)post({op:'restore_version',version:Number(button.dataset.historyVersion)});
};
$('closeHistory').onclick=()=>$('versions').close();
const groundActions={read_page:'已查阅当前页面',read_material:'已查阅本款资料',更新计划:'已制定核对计划',read_facts:'已读取商品资料',inspect_image:'已检查原图证据',search:'已查询同类参考',draft:'已拟定修订稿',audit:'已复核草稿',replan:'已调整核对计划',ask:'已请求商家核实',finish:'已结束核对','工具反馈':'已收到工具反馈'};
function evidenceTopics(state,questions){
  const topics=reviewTopics(state.groups||[[],[],[],[]],1).flat();
  return questions.map(q=>topics.find(t=>t.rows.some(row=>row.q===q))||{title:q,rows:[],count:0});
}
function drawEvidence(state,questions,waiting=false){
  const tools=$('tools');
  const rawQuestion=state.pending||state.deferredQuestion||'';
  const legacyReply=rawQuestion==='现有答复仍未确认商品事实。请提供实测结果或选择跳过。';
  const currentQuestion=legacyReply&&state.focus?.length?state.focus[0]:rawQuestion;
  const exampleQuestion=state.demo==='izzue' && /^请提供可核实的本款资料，回答：2XL 58 测量方式$/.test(currentQuestion);
  const question=exampleQuestion?'尺码表里，2XL 的胸围写着 58 厘米。这个数是衣服平铺后从一侧腋下量到另一侧的宽度，还是绕一圈的长度？':currentQuestion;
  const title=waiting?'款款正在核对':state.pending?'需要你确认':state.deferredQuestion?'等待实测结果':'核对完成';
  tools.innerHTML='<div class="chat-heading"><h2>'+esc(title)+'</h2><small>'+esc(state.name)+(state.demo==='izzue'?' · 本地案例':'')+'</small></div>';
  if(waiting){
    const status=document.createElement('p');status.id='groundEvents';status.className='fox-progress';status.setAttribute('role','status');tools.append(status);
  }else{
    const finding=document.createElement('p');finding.className='chat-message';
    finding.textContent=question||(state.proposalBase?'修订稿已就绪。':'本轮保留原页。');
    const feedback=state.replyFeedback||(legacyReply?'上次回复缺少这项问题所需的核实信息。':'');
    if(state.pending&&feedback){
      const why=document.createElement('p');why.setAttribute('role','status');why.textContent=feedback;
      tools.append(why);
    }
    if(state.pending||state.deferredQuestion){
      const fox=document.querySelector('header .brand img').cloneNode(false);
      fox.removeAttribute('style');fox.alt='';fox.className='progress-fox';finding.prepend(fox);
    }
    if(state.pending&&!state.numericConflict){
      const hint=document.createElement('small');
      hint.className='reply-example';hint.id='replyExample';
      const chestMethod=exampleQuestion||(/胸围|胸宽/.test(question)&&/平铺|量法|测量方式/.test(question));
      hint.textContent=chestMethod?'按实际量法回复「平铺」或「绕一圈」。还没测过，可以回复「暂时无法确认」。':'请填写已核实的结果。还没核实，可以回复「暂时无法确认」。';
      finding.append(hint);
    }
    tools.append(finding);
    if(state.issueTasks?.some(i=>i.status==='blocked')){
      const error=document.createElement('p');error.textContent='部分说明复核未通过，已保留原文。';tools.append(error);
    }
    if(hasReadyIssues()&&(state.pending||state.deferredQuestion))tools.append(restoreButton('查看已完成的修订',()=>{active='check';draw()}));
    if(state.pending||state.deferredQuestion){
      const reply=document.createElement('form');reply.className='chat-reply';
      reply.innerHTML='<label>商家回复<textarea required maxlength="2500" rows="2" placeholder="填写核实结果，或说明暂时无法确认"></textarea></label><div class="actions"><button type="submit">提交回复</button><button type="button" class="quiet">跳过此问题</button></div>';
      const field=reply.querySelector('textarea');field.value=supplement;
      if(finding.querySelector('.reply-example'))field.setAttribute('aria-describedby','replyExample');
      field.oninput=()=>{supplement=field.value;field.setCustomValidity('')};
      reply.onsubmit=e=>{e.preventDefault();if(busy)return;const material=field.value.trim();if(!material){field.setCustomValidity('请填写核实结果');field.reportValidity();return}post({op:'resume',material})};
      reply.querySelector('button[type=button]').onclick=()=>post({op:'resume',skip:true});
      if(state.numericConflict){
        field.value='';
        field.placeholder='保留原值时，填写已核实的量法或条件';
        reply.querySelector('button[type=submit]').textContent='保留原值，只补充说明';
        reply.onsubmit=e=>{e.preventDefault();if(!busy&&field.value.trim())post({op:'resume',resolution:'explain',material:field.value.trim()})};
        const correct=restoreButton('在原表下方添加更正说明',()=>{if(!busy)post({op:'resume',resolution:'correct'})});
        correct.type='button';reply.querySelector('.actions').prepend(correct);
        const pause=restoreButton('暂时无法确认',()=>{if(!busy)post({op:'resume',material:'暂时无法确认'})});
        pause.type='button';reply.querySelector('.actions').append(pause);
      }
      if(state.pending)tools.append(reply);
      else {const later=document.createElement('details');later.innerHTML='<summary>已有实测结果，继续补充</summary>';later.append(reply);tools.append(later)}
    }else tools.append(restoreButton(state.proposalBase?'查看修订对照':'返回咨询',()=>{if(state.proposalBase){active='check';draw()}else selectArea('revise')}));
  }
  $('overviewBtn')?.remove();$('message').hidden=true;
}
const foxEvents={
  '更新计划':['think','款款已制定核对计划'],
  '已整理本批咨询':['think','款款已整理买家咨询'],
  read_facts:['read','款款已查阅本款资料'],
  read_page:['read','款款已查阅商品原页'],
  read_material:['read','款款已查阅商家资料'],
  inspect_image:['read','款款已检查商品图片'],
  search:['read','款款已查阅同类参考'],
  '定位依据':['read','款款已找到对应的商品依据'],
  '核实依据':['read','款款已完成一项依据核对'],
  draft:['write','款款正在准备修订说明'],
  audit:['read','款款已复核修订说明'],
  replan:['write','款款正在按复核意见修改说明'],
  ask:['still','款款有一个问题想和你确认'],
  '待实测':['still','等待商家补充实测结果'],
  finish:['still','本轮核对完成']
};
function showRunProgress(target,plan,actions,headline,rest=false){
  if(!target)return;
  if(!target.firstElementChild){
    const fox=document.querySelector('header .brand img').cloneNode(false);
    fox.removeAttribute('style');fox.alt='';fox.className='progress-fox';
    const avatar=document.createElement('span');avatar.className='fox-avatar';
    avatar.setAttribute('aria-hidden','true');
    const dots=document.createElement('span');dots.className='fox-bubbles';
    for(let i=0;i<3;i++)dots.append(document.createElement('i'));
    avatar.append(fox,dots);
    target.replaceChildren(avatar,document.createElement('span'));
  }
  const event=foxEvents[actions.at(-1)];
  const message=headline||event?.[1]||'款款正在核对这批咨询';
  target.dataset.motion=rest?'still':event?.[0]||'think';
  if(target.lastElementChild.textContent!==message)target.lastElementChild.textContent=message;
}

function watchGround(body){
  const id=run.id,revision=run.revision,resume=body.op==='resume';
  drawEvidence(run,resume?run.focus:body.agentBatch?[]:body.questions.split('\n').filter(Boolean),true);
  const target=$('groundEvents');
  const local=run.mode!=='model';
  const initial=body.agentBatch?'款款正在整理本批咨询':resume?'款款正在核对你的答复':local?'款款正在准备案例核对计划':'款款正在制定核对计划';
  showRunProgress(target,[],[],initial);
  target?.scrollIntoView({block:'nearest'});
  let stopped=false,timer;
  async function tick(){
    try{
      const response=await fetch('/api/ground/'+encodeURIComponent(id)+'/'+revision);
      if(response.ok&&!stopped){
        const info=await response.json();
        if(!stopped&&info.actions?.length)showRunProgress(target,info.plan,info.actions);
      }
    }catch{}
    if(!stopped)timer=setTimeout(tick,450);
  }
  if(!local)timer=setTimeout(tick,200);
  function stop(){stopped=true;clearTimeout(timer)}
  stop.finish=async data=>{
    stop();
    const plan=data.groundPlan||[],actions=data.groundActions||[];
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    if(local){ // Present the completed local run as an explicitly labelled replay.
      await pause(450);
      showRunProgress(target,plan,[],'款款已制定计划');
      await pause(850);
      for(let i=0;i<actions.length;i++){
        showRunProgress(target,plan,actions.slice(0,i+1));
        await pause(600);
      }
    }
    showRunProgress(target,plan,actions,data.pending?'发现信息缺口，等待商家确认':'本轮核对完成',true);
    if(data.pending)await pause(500);
  };
  return stop;
}

function bindChangeLocator(comparison,left,right,changes,ready){
 if(!changes.length)return;
 const navigation=document.createElement('nav');
 navigation.className='change-locator';navigation.setAttribute('aria-label','定位修改');
 const heading=document.createElement('strong');heading.textContent='定位修改';navigation.append(heading);
 comparison.prepend(navigation);
 let selected=0;
 function align(pane,element,fraction=0){
   const box=element.getBoundingClientRect(),view=pane.getBoundingClientRect();
   pane.scrollTop+=box.top+box.height*fraction-view.top-pane.clientHeight*.42;
 }
 function locate(index){
   selected=index;
   comparison.dataset.editTarget=changes[index].target.dataset.target??String(changes[index].module);
   changes.forEach((change,i)=>{
     change.target.classList.toggle('change-selected',i===index);
     change.button.setAttribute('aria-pressed',String(i===index));
   });
   const item=changes[index];
   align(right,item.target);
   if(item.original)align(left,item.original,item.fraction||0);
 }
 changes.forEach((change,i)=>{
   const label='修改 '+(i+1);
   change.target.classList.add('review-change');
   change.target.dataset.changeLabel=label;
   change.button=restoreButton(label+(change.title?' · '+change.title:''),()=>locate(i));
   navigation.append(change.button);
 });
 const targetKey=returnToChange?.runId===run.id?returnToChange.target:null;
 returnToChange=null;
 const savedIndex=changes.findIndex(change=>(change.target.dataset.target??String(change.module))===targetKey);
 locate(Math.max(0,savedIndex));
 requestAnimationFrame(()=>{if(comparison.isConnected)navigation.scrollIntoView({block:'nearest',behavior:'instant'})});
 const observer=new ResizeObserver(()=>{if(right.isConnected)locate(selected);else observer.disconnect()});
 observer.observe(right);observer.observe(left);
 comparison.querySelectorAll('.original-pages').forEach(page=>observer.observe(page));
 ready.then(()=>requestAnimationFrame(()=>{if(right.isConnected)locate(selected)}));
}
function pairedChanges(left,right,blocks,original){
 if(!run.originalImages){
   return ['.cover','.feature','.spec','.note'].flatMap((selector,i)=>{
     const target=right.querySelector(selector);
     return target&&JSON.stringify(blocks[i])!==JSON.stringify(original[i])?
       [{target,original:left.querySelector(selector),title:blocks[i][0],module:i}]:[];
   });
 }
 const sheets=left.querySelectorAll('[data-sheet]');
 const notes=artworkNotes(blocks);
 return [...right.querySelectorAll('[data-art-note]')].map(target=>{
   const note=notes[Number(target.dataset.artNote)];
   const slices=sheets[note.page]?.querySelectorAll('[data-slice]')||[];
   const slice=[...slices].find(el=>note.y>=Number(el.dataset.from)&&note.y<=Number(el.dataset.to));
   const fraction=slice?(note.y-Number(slice.dataset.from))/(Number(slice.dataset.to)-Number(slice.dataset.from)):0;
   return {target,original:slice,fraction,title:note.block[0]};
 });
}

function locateEditor(pane,target,styled){
 if(!target)return;
 target.classList.add('editing-note');
 function align(){
   if(active!=='edit'||!pane.contains(target))return;
   pane.scrollTop+=target.getBoundingClientRect().top-pane.getBoundingClientRect().top-pane.clientHeight*.35;
 }
 requestAnimationFrame(align);
 Promise.allSettled([styled,...Array.from(pane.querySelectorAll('img'),img=>img.decode())])
   .then(()=>requestAnimationFrame(align));
}
function draw(){
 const vs=run.versions,v=vs.at(-1),b=v.blocks;
 layout();if(selectingSource)return;
 $('empty').hidden=true;
 let styled;
 $('preview').classList.toggle('editor-pane',active==='edit');
 if(consultationOnly()||active==='ground')$('preview').replaceChildren();
 else $('preview').innerHTML=page(active==='materials'?vs[0].blocks:b);
 $('overviewBtn')?.remove();
 $('preview').classList.toggle('clean-detail',!!(run.cleanSegments||run.originalArt));
 if(run.originalImages&&!consultationOnly()&&active!=='ground'){
  const bar=document.createElement('div');bar.className='restore-toolbar';bar.id='overviewBtn';

  if(!['materials','versions'].includes(active)||run.restoreRequired){
   if(run.originalArt){if(active==='check'&&b[3][1])bar.append(reviewPlacement())}
   else bar.append(restoreButton(run.cleanSegments?'核对底图':'还原详情长图',openRestorer));
  }
  if(active==='check'&&b[3][1]&&(run.cleanSegments||run.originalArt))bar.append(restoreButton('调整文字样式',openStyle));
  $('canvasTitle').after(bar);
  if(run.restoreRequired){
   $('tools').innerHTML='<h2>确认详情正文</h2><p>核对正文的起点、终点与接缝，再导入买家咨询。</p>';
   $('tools').append(restoreButton('核对详情长图',openRestorer));$('trace').replaceChildren();gate();return;
  }
  const previewBlocks=active==='materials'?vs[0].blocks:b;
  styled=styleArtwork($('preview'),previewBlocks).catch(()=>{$('message').textContent='字体载入失败，请重新选择。'});
 }
 if(!['materials','versions'].includes(active))document.querySelectorAll('#preview .cover,#preview .feature,#preview .spec,#preview .note').forEach((el,i)=>{el.classList.toggle('selected',active==='edit'&&i===section);el.dataset.editname=run.originalImages?'选购说明':['首屏','商品细节','规格','选购说明'][i];el.tabIndex=0;el.setAttribute('aria-label','编辑：'+b[i][0]);el.setAttribute('role','button');el.onclick=()=>{if(run.originalArt&&el.dataset.target){openPositionEditor(el.dataset.target);return}area='create';section=run.originalImages?3:i;active='edit';draw();$('title').focus()};el.onkeydown=e=>{if(e.key==='Enter')el.click()}});
 document.querySelectorAll('[data-tab]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.tab===active));
 $('message').hidden=active!=='review'&&!$('message').textContent;
 $('trace').innerHTML='';let t=$('tools');
 if(area==='revise'&&active==='check'&&vs.length>1){t.replaceChildren()}else if(['materials','versions','revisionHome'].includes(active)){renderWorkPanel(t,v)}else if(active==='ground'){
   drawEvidence(run,run.focus||[]);
 }else if(active==='poster'){
  t.innerHTML='<h2>生成商品长图</h2><p>使用当前稿的商品图片、规格和选购说明，排成一张宽 1080 像素的 PNG。</p><button id="makePoster">生成并下载 PNG</button><p id="posterStatus" role="status"></p>';
  $('makePoster').onclick=()=>exportPoster(b);
 }else if(active==='edit'){
 const notes=run.originalImages?artworkNotes(b):[];
 const choices=notes.length?notes.map(n=>({key:String(n.index),block:n.block})):
   b.flatMap((block,i)=>!run.originalImages||i===3?[{key:String(i),block}]:[]);
 const selected=choices.find(c=>c.key===(notes.length?editTarget:String(section)))||choices[0];
 const key=notes.length?'note:'+selected.key:section;
 if(notes.length){editTarget=selected.key;section=3}
 t.innerHTML='<h2>修改页面文案</h2><label>正在编辑<select id="module"></select></label><label>标题<input id="title"></label><label>正文<textarea id="body"></textarea></label><button id="save">保存这一处修改</button>';
 for(const [i,c] of choices.entries())$('module').add(new Option((notes.length>1?'修改 '+(i+1)+' · ':'')+c.block[0],c.key));
 $('module').value=selected.key;
 $('module').onchange=()=>{if(notes.length)editTarget=$('module').value;else section=Number($('module').value);draw()};
 const fields=savedInputs[key]||selected.block;
 $('title').value=fields[0];$('body').value=fields[1];
 const remember=()=>{savedInputs[key]=[$('title').value,$('body').value]};
 $('title').oninput=remember;$('body').oninput=remember;
 $('save').onclick=()=>post({op:'edit',module:section,target:notes.length?editTarget:'current',title:$('title').value,text:$('body').value});
 const pane=$('preview');
 const target=notes.length?pane.querySelector('[data-target="'+editTarget+'"]'):pane.querySelector(['.cover','.feature','.spec','.note'][section]);
 locateEditor(pane,target,styled);
 }else if(active==='review'){
  const source=run.focus||[];
  t.innerHTML=run.pending&&!importing?'<small class="flag">等待资料</small><h2>补充商品信息</h2><blockquote>'+esc(source[0]||run.goal)+'</blockquote><p>'+esc(run.pending)+'</p><label>商家实测记录<textarea id="material" placeholder="填写本款实测结果"></textarea></label><button id="resume">用实测资料修订</button><button id="skip" class="quiet">跳过，保留原文</button>':'<h2>导入客服咨询记录</h2><label>导入方式<select id="entryMode"><option value="excel">上传 Excel</option><option value="text">粘贴文本</option></select></label><label id="excelEntry">选择 Excel 文件<input type="file" id="sheetFile" accept=".xlsx"></label><label id="textEntry" hidden>咨询内容（每行一条）<textarea id="questions"></textarea></label><div class="actions"><button id="classify">开始 Agent 核对</button></div><p id="sheetStatus" role="status"></p><div id="batchResult"></div>';
  if(importing && (run.pending||run.proposalBase&&!run.approval)){const resume=document.createElement('button');resume.className='quiet';resume.textContent='继续上次修订';resume.onclick=()=>{importing=false;active='ground';draw()};t.append(resume)}
  if(run.pending&&!importing){$('material').value=supplement;$('material').oninput=e=>supplement=e.target.value;$('resume').onclick=()=>post({op:'resume',material:$('material').value});$('skip').onclick=()=>post({op:'resume',skip:true})}
  else{const lines=suggestions(run);$('questions').placeholder=lines.join('\n')||'每行填写一条买家提问';$('questions').value=pasted;$('questions').oninput=e=>pasted=e.target.value;bindBatch()}
 }else{
  const prev=vs.find(version=>version.n===run.proposalBase)||vs.at(-2);const diff=prev?b.map((x,i)=>JSON.stringify(x)!==JSON.stringify(prev.blocks[i])?i:-1).filter(i=>i>=0):[];const names=['首屏','商品细节','规格','选购说明'];
  t.innerHTML='<h2>确认修订</h2>'+
   (prev?diff.map(i=>'<div class="patch"><b>'+names[i]+'</b><div class="old"><small>原文</small>'+esc(prev.blocks[i].join('\n'))+'</div><div class="next"><small>现稿</small>'+esc(b[i].join('\n'))+'</div></div>').join(''):'<p>核对右侧详情页后，即可批准首版。</p>')+
   (run.pending?'<p class="flag">还有待补资料，处理后可批准。</p><button id="backReview">去补资料</button>':run.approval===v.n?'<p class="flag">已确认，可以导出。</p>':'<button id="approve">确认使用更新版</button>')+
   '<details><summary>商品依据与参考</summary>'+run.facts.map(x=>'<p>'+esc(x)+'</p>').join('')+domesticRefs(run.refs).map(r=>'<p><a target="_blank" rel="noopener" href="'+esc(r.url)+'">'+esc(r.title)+'</a> · 快照</p>').join('')+'</details><details><summary>查看执行记录</summary>'+run.trace.map(x=>'<p><b>'+esc(x.action)+'</b><br>'+esc(x.result)+'</p>').join('')+'</details>';

  if($('approve'))$('approve').onclick=()=>post({op:'approve'});if($('backReview'))$('backReview').onclick=()=>{active='review';draw()};
 }

 if(!importing&&area==='revise'&&active==='check'&&!run.originalArt)locationNotes(t);
 if(area==='create'&&!choosing){const back=document.createElement('button');back.className='quiet';back.textContent='返回买家咨询';back.onclick=()=>selectArea('revise');t.append(back)}
 if(area!=='revise'&&active==='check'&&run.modelCalls?.length){const log=document.createElement('details'),title=document.createElement('summary');title.textContent='本次商品任务的模型调用';log.append(title);for(const call of run.modelCalls){const line=document.createElement('p');line.textContent=[call.role,call.model,call.seconds+' 秒',(call.usage?.total_tokens??'未知')+' tokens'].join(' · ');log.append(line)}t.append(log)}

 if(area==='revise' && active==='check'){
   const base=vs.find(version=>version.n===run.proposalBase)||(vs.length>1?vs[0]:null);
   if(base){
     const changed=b.map((block,i)=>JSON.stringify(block)!==JSON.stringify(base.blocks[i])?i:-1).filter(i=>i>=0);
     const titles=['首屏','商品细节','商品规格','选购说明'];
     const comparison=$('comparison');
     comparison.hidden=false;
     comparison.innerHTML='<div class="review-pair"><section><h3>原版</h3><div class="pair-body"></div></section><section><h3>更新版</h3><div class="pair-actions"></div><div class="pair-body"></div></section></div>';
     const [left,right]=comparison.querySelectorAll('.pair-body');
     left.innerHTML=page(vs[0].blocks);right.innerHTML=page(b);
     $('preview').replaceChildren();$('preview').hidden=true;
     $('canvasTitle').textContent='修订对照';$('canvasTip').textContent='';
     const actions=comparison.querySelector('.pair-actions');
     const bar=$('overviewBtn');
     if(bar){actions.append(...bar.children);bar.remove()}
     const ready=Promise.allSettled([
       ...(run.originalImages?[styleArtwork(left,vs[0].blocks),styleArtwork(right,b)]:[]),
       ...[...comparison.querySelectorAll('img')].map(img=>img.decode())
     ]);
     bindChangeLocator(comparison,left,right,pairedChanges(left,right,b,vs[0].blocks),ready);
     const confirmed=run.approval===v.n&&(!run.pending||hasReadyIssues());
     if(confirmed){
       const download=restoreButton('导出修订版',async()=>{download.disabled=true;try{await exportPoster(b)}finally{download.disabled=false}});
       actions.prepend(download);
     }else if(run.pending&&!hasReadyIssues()){
       actions.prepend(restoreButton('继续核对',()=>{active='ground';draw()}));
     }else{
       const approve=restoreButton('确认修订',()=>post({op:'approve'}));
       approve.id='approve';actions.prepend(approve);
     }
     if(run.issueTasks?.length&&(run.pending||run.deferredQuestion))actions.append(restoreButton('继续核实问题',()=>{active='ground';draw()}));
     if((changed.length||run.originalImages&&artworkNotes(b).length)&&!confirmed&&(!run.pending||hasReadyIssues())){
       const edit=restoreButton('编辑修订内容',()=>{editTarget=comparison.dataset.editTarget||'current';section=run.originalImages?3:Number(editTarget);active='edit';draw()});
       const skip=restoreButton('移除这处修改',()=>{
         const selected=comparison.querySelector('.change-selected');
         if(!selected)return;
         const key=comparison.dataset.editTarget;
         post({op:'remove_note',target:key==='current'?key:Number(key)});
       });
       skip.className='quiet';actions.append(edit,skip);
     }
     const foot=document.createElement('div');foot.className='review-footer';
     const journal=document.createElement('details');journal.className='review-journal';
     const summary=document.createElement('summary');summary.textContent='执行记录';
     const list=document.createElement('ol');
     for(const entry of run.trace||[]){
       const row=document.createElement('li'),label=document.createElement('strong');
       label.textContent=groundActions[entry.action]||entry.action;row.append(label);
       if(entry.result&&!['read_facts','inspect_image','定位依据','调用模型'].includes(entry.action)){
         const detail=document.createElement('span');detail.textContent=entry.result;row.append(detail);
       }
       list.append(row);
     }
     journal.append(summary,list);
     const again=restoreButton('继续导入咨询',()=>selectArea('revise'));again.className='quiet';
     foot.append(journal,again);comparison.append(foot);
   }else{
     const again=restoreButton('继续导入咨询',()=>selectArea('revise'));t.append(again);
   }
 }
 groupPanelActions(t);
 t.querySelectorAll('[data-note]').forEach(groupPanelActions);
 gate()
}
async function exportPoster(blocks){
 if(!exportAvailable())return;
 const status=$('exportStatus');
 try {
   if(run.originalImages){await exportOriginal(blocks);return}
   const photo=new Image();photo.src=run.hero;await photo.decode();
   const canvas=document.createElement('canvas');canvas.width=1080;
   const ctx=canvas.getContext('2d'), lines=[];let y=620;
   function add(text,font,gap,color){
     ctx.font=font;
     for(const paragraph of text.split('\n')){
       let line='';
       for(const ch of paragraph){
         if(line && ctx.measureText(line+ch).width>964){lines.push([line,font,y,color]);y+=gap;line=''}
         line+=ch;
       }
       lines.push([line,font,y,color]);y+=gap;
     }
   }
   for(const [title,body] of blocks){
     add(title,'bold 48px sans-serif',64,'#20212a');y+=12;
     add(body,'32px sans-serif',50,'#464854');y+=54;
   }
   canvas.height=y;ctx.fillStyle='#ffffff';ctx.fillRect(0,0,1080,y);
   const scale=Math.max(1080/photo.width,540/photo.height);
   ctx.save();ctx.beginPath();ctx.rect(0,0,1080,540);ctx.clip();
   ctx.drawImage(photo,(1080-photo.width*scale)/2,(540-photo.height*scale)/2,photo.width*scale,photo.height*scale);ctx.restore();
   for(const [line,font,top,color] of lines){ctx.font=font;ctx.fillStyle=color;ctx.fillText(line,58,top)}
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error();
   const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=run.name+'-修订版.png';a.click();
   setTimeout(()=>URL.revokeObjectURL(url),30000);status.textContent='已生成 PNG · 1080 × '+canvas.height;
 }catch(e){status.textContent=e.message||'长图生成失败，请检查商品图片后重试。'}
}
(async()=>{configured=(await(await fetch('/api/status')).json()).configured;$('liveChoice').hidden=!configured||hasExampleArt();$('liveImport').checked=configured;updateRefs();note();try{
 const legacyId=localStorage.getItem('page-agent-last');
 if(legacyId && !localStorage.getItem('kk-flow-migrated')){
   const legacy=await getSavedRun(legacyId);
   if(legacy)rememberCurrent(legacy);
   localStorage.setItem('kk-flow-migrated','1');
 }
 }catch(error){$('sourceStatus').textContent=error.message;}layout()})();
