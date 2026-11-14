const $ = selector => document.querySelector(selector);
let current = 'map', history = [], relations = false, context = null, expanded = false;
const featureContent = $('#feature article').innerHTML;
const positions = new Map();
function show(page, back = false) {
  positions.set(current, [scrollX, scrollY]);
  if (!back) history.push(current);
  current = page;
  document.body.classList.toggle('chat-open', page === 'question');
  document.querySelectorAll('main > section').forEach(section => section.hidden = section.id !== page);
  document.querySelectorAll('nav [data-page]').forEach(button => { if (button.dataset.page === (page === 'question' ? 'question' : 'map')) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current'); });
  if (page === 'map') renderMap();
  if (page === 'question') resizeInput();
  requestAnimationFrame(() => scrollTo(...(positions.get(page) || [0, 0])));
}
function renderMap() {
  const diagram = $('#diagram'); diagram.replaceChildren();
  const items = relations ? [
    ['feature','Batch status','功能','取得固定狀態',80,230],
    ['method','batch_status','方法','回傳 ready 字串',440,150],
    ['source','service.py','來源','第 1–2 行',800,150],
    ['method','caller','呼叫端','使用狀態與其他處理結果',440,350],
  ] : [
    ['map','批次查詢專案','專案','已整理的功能與來源',80,300],
    ['feature','Batch status','功能','取得目前批次狀態',460,100],
    ['feature','分類圖表','功能候選','文件支持，實作未確認',460,270],
    ['feature','批次資料處理階段','功能','其他功能保留概覽',460,440],
  ];
  if(relations&&expanded)for(let i=0;i<7;i++)items.push(['source',`pipeline_${i}.py · process_${i}`,'其他實作來源',`長名稱批次資料處理與結果彙整階段 ${i}`,800,340+i*170]);
  diagram.style.width = '1120px'; diagram.style.height = (relations&&expanded?1580:640)+'px';
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg'); svg.classList.add('connections');
  svg.innerHTML = '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1L7 4L1 7"/></marker></defs>';
  const routes = relations ? [['M320 280 C380 280 380 200 440 200','navigation'],['M680 200 H800','navigation'],['M560 350 V260','call']] : [['M320 350 C390 350 390 150 460 150',''],['M320 350 C390 350 390 320 460 320',''],['M320 350 C390 350 390 490 460 490','']];
  routes.forEach(([d,kind]) => { const path=document.createElementNS(svg.namespaceURI,'path'); path.setAttribute('d',d); path.setAttribute('class',kind); if(kind==='call')path.setAttribute('marker-end','url(#arrow)');svg.append(path); }); diagram.append(svg);
  for (const [x,label] of [[80,relations?'目前功能':'專案'],[440,relations?'實作與呼叫':'功能'],[800,'來源']]) { const lane=document.createElement('span'); lane.className='lane';lane.textContent=label;lane.style.left=x+'px';lane.style.top='30px';diagram.append(lane); }
  items.forEach(([page,name,type,description,x,y]) => {
    const button=document.createElement('button'); button.className='node '+(page==='method'?'method':page==='source'?'file':'');button.style.left=x+'px';button.style.top=y+'px';
    for(const [tag,text] of [['small',type],['strong',name],['span',description]]) {const element=document.createElement(tag);element.textContent=text;button.append(element);}
    button.addEventListener('click',()=>{
      if(page==='feature') {
        const known=name==='Batch status';$('#feature h1').textContent=name;$('#feature .heading>div>p:last-child').textContent=known?'取得目前批次狀態。':description;
        $('#feature article').innerHTML=known?featureContent:'<h2>用途與角色</h2><p></p><h2>來源與限制</h2><p>此示例沒有可查證的流程與實作對照，不產生步驟或方法。</p><button data-source="README.md">README.md · 文件來源</button>';
        if(!known)$('#feature article>p').textContent=description;
        $('#feature [data-graph]').hidden=!known;$('#feature [data-ask]').dataset.ask=name;
      }
      if(page==='source'){openSource(name.split(' · ')[0]);return;}
      if(page==='method'&&name==='caller'){$('#status').textContent='此原型以 batch_status 展示方法閱讀；caller 僅示範已知呼叫位置。';return;}
      show(page);
    });diagram.append(button);
  });
  if(relations) { const label=document.createElement('span');label.className='edge-label';label.textContent='呼叫';label.style.left='572px';label.style.top='290px';diagram.append(label); }
  $('#mapTitle').textContent = relations ? 'Batch status · 來源與核心關係' : '專案與功能';$('#backOverview').hidden=!relations;$('#supplement').hidden=!relations;$('#expandSources').hidden=!relations;
}
document.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-page'))show(button.dataset.page);
  if(button.hasAttribute('data-back'))show(history.pop()||'map',true);
  if(button.hasAttribute('data-source'))openSource(button.dataset.source||'service.py');
  if(button.hasAttribute('data-graph')){relations=true;show('map');}
  if(button.hasAttribute('data-ask')){context=button.dataset.ask;$('#context').textContent=context+' · 移除';$('#context').hidden=false;show('question');$('#questionInput').focus();}
});
function openSource(path){
  $('#source h1').textContent=path;
  const index=path.match(/^pipeline_(\d+)\.py$/)?.[1];
  $('#source pre').textContent=path==='README.md'?'1  # 批次查詢說明\n2\n3  使用 Python 提供狀態查詢與分類圖表。\n4\n5  文件支持圖表，實作仍需確認。':index!==undefined?`1  def process_${index}():\n2      return ${index}`:"1  def batch_status():\n2      return 'ready'";
  show('source');
}
$('#context').addEventListener('click',()=>{context=null;$('#context').hidden=true;});
$('#backOverview').addEventListener('click',()=>{relations=false;renderMap();});
$('#expandSources').addEventListener('click',()=>{expanded=!expanded;$('#expandSources').setAttribute('aria-expanded',String(expanded));$('#expandSources').textContent=(expanded?'收合':'展開')+'其他實作來源 · 7';renderMap();});
$('#zoom').addEventListener('input',()=>{const scale=Number($('#zoom').value)/100;$('#diagram').style.transform=`scale(${scale})`;$('#canvas').style.height=640*scale+'px';$('#scale').value=Math.round(scale*100)+'%';});
$('#model').addEventListener('change',()=>$('#status').textContent='模型選擇已保留於本原型；正式產品在下一次請求套用所選模型。');
$('#toggleNavigation').addEventListener('click',()=>{const expanded=$('.shell').classList.toggle('expanded');$('#toggleNavigation').setAttribute('aria-expanded',String(expanded));$('#toggleNavigation').setAttribute('aria-label',expanded?'收合導覽':'展開導覽');});
$('#refreshAnalysis').addEventListener('click',()=>$('#status').textContent='重新分析操作預覽；未發送模型請求或改動索引。');
$('#leaveProject').addEventListener('click',()=>show('empty'));
$('#changeProject').addEventListener('click',()=>show('empty'));
$('#selectProject').addEventListener('click',()=>{relations=false;show('map');});
$('#newConversation').addEventListener('click',()=>{$('#conversation').replaceChildren();$('#context').hidden=true;$('#questionInput').value='';resizeInput();$('#status').textContent='已開始原型新對話，專案與模型選擇仍保留。';});
function resizeInput(){const input=$('#questionInput');input.style.height='44px';input.style.height=Math.min(160,input.scrollHeight+2)+'px';}
$('#questionInput').addEventListener('input',resizeInput);
$('#questionInput').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();document.querySelector('form').requestSubmit();}});
document.querySelector('form').addEventListener('submit',event=>{
  event.preventDefault();const input=$('#questionInput'),question=input.value.trim();if(!question)return;
  for(const [role,text,className] of [['你',question,'user-message'],['AI','這是聊天室互動預覽，沒有呼叫模型。正式產品會在此顯示來源查證後的回答，並保留來源、重試與對話紀錄。','assistant-message']]){
    const message=document.createElement('div');message.className=className;const label=document.createElement('strong');label.className='role';label.textContent=role;const body=document.createElement('p');body.textContent=text;message.append(label,body);$('#conversation').append(message);
  }
  input.value='';resizeInput();$('#conversation').scrollTop=$('#conversation').scrollHeight;
});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&current!=='map')show(history.pop()||'map',true);});
renderMap();
