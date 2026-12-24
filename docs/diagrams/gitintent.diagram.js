/* GitIntent: every agent turn is saved with its reasoning, and the next session can search it.
   Built with https://github.com/freddyp3/architecture-diagram-kit */
const DIAGRAM={
 title:'GitIntent',
 canvas:[1324,680], card:{layout:'stacked',w:170},
 nodes:{
  agent: {label:'OpenCode agent', icon:'opencode', x:145, y:147},
  plugin:{label:'Capture plugin', icon:'plug',     x:371, y:147},
  cli:   {label:'gi CLI',         icon:'terminal', x:597, y:147},
  server:{label:'FastAPI server', icon:'fastapi',  x:823, y:147},
 },
 groups:{
  memory:{label:'searchable memory', x:964, y:60, join:'plus', tiles:[
   {icon:'voyage',label:'Voyage AI'}, {icon:'redis',label:'Redis'}]},
  result:{label:'why code changed', x:332, y:370, w:560, h:250, image:'gitintent-search.svg'},
 },
 edges:{
  turn:  'M230 147H286',
  save:  'M456 147H512',
  post:  'M682 147H738',
  store: 'M908 147H964',
  search:{d:'M1114 234V495H892', label:'gi search'},
  reuse: {d:'M332 495H145V217', label:'next session'},
 },
 steps:[
  {at:['agent']}, {along:['turn'],dur:.5}, {at:['plugin']}, {along:['save'],dur:.5}, {at:['cli']}, {along:['post'],dur:.5}, {at:['server']},
  {along:['store'],dur:.5}, {at:['memory']}, {along:['search'],dur:1}, {at:['result']}, {along:['reuse'],dur:1}, {at:['agent']},
 ],
 /* Official logos: OpenCode from Simple Icons (CC0), Voyage from Lobe Icons (MIT) */
 icons:{
  opencode:'<g transform="translate(-14 -14) scale(1.1667)"><path fill="var(--ink)" d="M22 24H2V0h20zM17 4.8H7v14.4h10z"/></g>',
  voyage:'<g transform="translate(-14 -14) scale(1.1667)"><path fill="#012E33" d="M5.407 0v.066a.974.974 0 00-.048.245c-.011.11-.016.208-.016.295 0 .339.043.715.128 1.13.097.405.274.912.531 1.524l7.125 16.366L20.011 3.39c.161-.404.333-.846.515-1.327.182-.48.273-.966.273-1.458a1.406 1.406 0 00-.096-.54V0H24v.066c-.204.207-.45.578-.74 1.114-.29.535-.606 1.195-.949 1.982L13.095 24h-1.287L3.075 3.965c-.204-.47-.418-.923-.644-1.36-.214-.437-.418-.83-.61-1.18-.194-.36-.365-.66-.515-.9A5.666 5.666 0 001 .064V0h4.407z"/></g>',
  plug:'<path d="M-5-13v7M5-13v7M0 6v8" fill="none" stroke="#8b5cf6" stroke-width="3" stroke-linecap="round"/><path d="M-10-6h20v4a10 10 0 0 1-20 0z" fill="#8b5cf6"/>',
  terminal:'<rect x="-14" y="-12" width="28" height="24" rx="5" fill="#f59e0b"/><path d="M-8-5l5 5-5 5M1 6h7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
 },
};
