import { writeFileSync } from 'node:fs';
import { startHarness } from '../../../tools/agent/harness.mjs';

const harness = await startHarness();
try {
  const { rasterizeCurve } = await harness.load('/src/core/curve.ts');
  const { VoxelBuilder } = await harness.load('/src/agent/builder.ts');
  const { toProjectFile, readProject } = await harness.load('/src/agent/project.ts');
  const b = new VoxelBuilder();
  const palette = [
    ['Graphite shell','#101924',.58,.32], ['Beveled gunmetal','#394a5b',.70,.29], ['Brushed slate','#253648',.55,.42],
    ['Amber enamel bed','#301f25',.22,.66], ['Rose enamel bed','#2b213d',.23,.64], ['Teal enamel bed','#142e37',.27,.62],
    ['Copper pencil line','#a75e44',.52,.39], ['Rose pencil line','#925b96',.43,.40], ['Teal pencil line','#3b8989',.46,.34],
    ['Marigold','#ffbf66',.39,.31,'#ff9a3d',.21], ['Pale brass','#ffe3ab',.41,.33,'#ffc272',.13], ['Persimmon','#df7354',.32,.35,'#ec663c',.22],
    ['Orchid','#ed86df',.28,.35,'#de57c9',.34], ['Pearl pink','#ffc7df',.29,.33,'#f58ab6',.21], ['Guava','#e778a2',.34,.36,'#e85f99',.25],
    ['Sea glass','#5cdec7',.27,.32,'#3ae5ba',.24], ['Foam','#bbffe9',.30,.33,'#65fbcf',.19], ['Lagoon blue','#50a9d8',.35,.38,'#2998ce',.23],
    ['Pale alloy lettering','#c5d1d8',.39,.42], ['Titanium hardware','#8f9da6',.77,.30],
  ];
  b.registerMaterials(palette.map(([name,baseColor,metallic,roughness,emissive,emissiveIntensity])=>({name,baseColor,metallic,roughness,emissive,emissiveIntensity})));
  function plate(x,z,hx,hz,cut,y0,y1,mat) {
    for (let dz=-hz;dz<=hz;dz++) {
      const trim = Math.max(0,Math.abs(dz)-hz+cut);
      b.box([x-hx+trim,y0,z+dz],[x+hx-trim,y1,z+dz],mat);
    }
  }
  const signatures = [];
  function ring(cx,cz,points,mode,radius,y,mat,report=true) {
    const p = points.map(([x,z])=>[cx+x,y,cz+z]);
    if (p[0].join()===p.at(-1).join()) throw new Error('闭环控制点禁止手动首尾重复');
    const result = rasterizeCurve(p,mode,radius,undefined,undefined,true);
    if (result.limited || !result.cells.length) throw new Error(`曲线超预算：${mat}`);
    if (report) {
      const openKeys = new Set(rasterizeCurve(p,mode,radius).cells.map(v=>v.join()));
      const addedByClosing = result.cells.filter(v=>!openKeys.has(v.join())).length;
      if (!addedByClosing) throw new Error(`闭合未新增体素：${mat}`);
      signatures.push({material:mat,mode,radius,controls:p.length,closedCells:result.cells.length,addedByClosing});
    }
    for (const [x,y,z] of result.cells) b.set(x,y,z,mat);
  }
  const cutRect=(hx,hz,c)=>[[-hx+c,-hz],[hx-c,-hz],[hx,-hz+c],[hx,hz-c],[hx-c,hz],[-hx+c,hz],[-hx,hz-c],[-hx,-hz+c]];
  const glyph={A:'010/101/111/101/101',B:'110/101/110/101/110',C:'111/100/100/100/111',D:'110/101/101/101/110',E:'111/100/110/100/111',F:'111/100/110/100/100',G:'111/100/101/101/111',H:'101/101/111/101/101',I:'111/010/010/010/111',L:'100/100/100/100/111',M:'101/111/111/101/101',N:'101/111/111/111/101',O:'111/101/101/101/111',P:'110/101/110/100/100',R:'110/101/110/101/101',S:'111/100/111/001/111',T:'111/010/010/010/010',U:'101/101/101/101/111',W:'101/101/111/111/101',Y:'101/101/010/010/010',Z:'111/001/010/100/111','-':'000/000/111/000/000','0':'111/101/101/101/111','1':'010/110/010/010/111','2':'111/001/111/100/111','3':'111/001/111/001/111',' ':'000/000/000/000/000'};
  function text(label,x,z,y,mat) {
    [...label].forEach((ch,i)=>glyph[ch].split('/').forEach((row,dz)=>[...row].forEach((v,dx)=>{ if(v==='1') b.set(x+i*4+dx,y,z+dz,mat); })));
  }
  plate(0,0,160,65,10,0,2,'Graphite shell');
  plate(0,0,158,64,9,3,3,'Beveled gunmetal');
  plate(0,0,156,62,8,4,4,'Brushed slate');
  const panels = [
    [-104,'Amber enamel bed','Copper pencil line','Marigold','01 FACET','LINEAR'],
    [0,'Rose enamel bed','Rose pencil line','Pearl pink','02 PETALS','BEZIER'],
    [104,'Teal enamel bed','Teal pencil line','Sea glass','03 TIDE','CATMULL-ROM'],
  ];
  for (const [x,bed,pencil,main,label,mode] of panels) {
    plate(x,0,49,59,5,5,5,bed);
    ring(x,0,cutRect(47,57,4),'linear',0,5,pencil,false);
    for (const sign of [-1,1]) {
      b.box([x-39,6,sign*47],[x-34,6,sign*47],pencil);
      b.box([x+34,6,sign*47],[x+39,6,sign*47],pencil);
      b.set(x-41,6,sign*47,'Titanium hardware');
      b.set(x+41,6,sign*47,'Titanium hardware');
    }
    text(label,x-41,50,6,main);
    text(mode,x+42-(mode.length*4-1),50,6,'Pale alloy lettering');
  }
  const facet = [[0,-38],[11,-26],[23,-26],[23,-13],[36,0],[23,13],[23,26],[11,26],[0,38],[-11,26],[-23,26],[-23,13],[-36,0],[-23,-13],[-23,-26],[-11,-26]];
  function scale(points,sx,sz=sx) {return points.map(([x,z])=>[Math.round(sx*x),Math.round(sz*z)]);}
  ring(-104,-2,facet,'linear',2,7,'Marigold');
  ring(-104,-2,scale(facet,.72),'linear',1,6,'Persimmon');
  ring(-104,-2,[[0,-17],[14,0],[0,17],[-14,0]],'linear',2,7,'Pale brass');
  ring(-104,-2,[[0,-6],[5,0],[0,6],[-5,0]],'linear',1,6,'Marigold');
  for(const x of [-36,36]) for(const z of [-34,34]) ring(-104+x,z-2,[[0,-3],[3,0],[0,3],[-3,0]],'linear',1,6,'Copper pencil line',false);

  const petals = [[0,-45],[23,-34],[19,-17],[35,-22],[44,0],[35,22],[19,17],[23,34],[0,45],[-23,34],[-19,17],[-35,22],[-44,0],[-35,-22],[-19,-17],[-23,-34]];
  ring(0,-2,petals,'bezier',2,7,'Orchid');
  ring(0,-2,scale(petals,.70),'bezier',1,6,'Guava');
  const almond = [[0,-16],[10,-8],[10,8],[0,16],[-10,8],[-10,-8]];
  for(let i=0;i<4;i++) {
    const angle=i*Math.PI/2; const f=([x,z])=>[Math.round(x*Math.cos(angle)-z*Math.sin(angle)),Math.round(x*Math.sin(angle)+z*Math.cos(angle))];
    ring(0,-2,almond.map(([x,z])=>f([Math.round(x*.65),Math.round(z*.78)-12])),'bezier',1,6,'Pearl pink');
  }
  for(const x of [-32,32]) for(const z of [-32,32]) ring(x,z-2,[[0,-5],[5,0],[0,5],[-5,0]],'bezier',1,6,'Rose pencil line',false);

  const tide = [[-35,11],[-29,-14],[-10,-31],[14,-37],[34,-27],[37,-11],[26,-1],[8,0],[-6,9],[-13,22],[-23,31],[-34,27]];
  const inverse = (points)=>points.map(([x,z])=>[-x,-z]);
  ring(104,-2,tide,'catmull-rom',2,7,'Sea glass');
  ring(104,-2,inverse(tide),'catmull-rom',2,7,'Lagoon blue');
  // Small loops inside both crests read as trapped bubbles.
  const bubble = [[-6,-4],[0,-8],[7,-5],[8,2],[3,7],[-5,6],[-8,2]];
  ring(101,-23,bubble,'catmull-rom',1,6,'Foam');
  ring(107,19,inverse(bubble),'catmull-rom',1,6,'Foam');
  for(const [x,z] of [[-33,-30],[33,30],[-40,-23],[40,23]]) {
    ring(104+x,z-2,[[0,-3],[3,0],[0,3],[-3,0]],'catmull-rom',1,6,'Teal pencil line',false);
  }
  const scene = toProjectFile(b,{name:'CLOSED FORMS / Facet · Petals · Tide',settings:{connectivity:'faces',voxelSizeMm:1}});
  const native = readProject(scene);
  if (native.world.isEmpty || native.materialSeeds.length !== palette.length) throw new Error('原生回读失败');
  const saved=JSON.stringify(scene,null,2)+'\n';
  if (!process.argv.includes('--dry-run')) {
    writeFileSync(new URL('scene.pixel3d.json',import.meta.url),saved);
    writeFileSync(new URL('closure-audit.json',import.meta.url),JSON.stringify(signatures,null,2)+'\n');
  }
  console.log(`${native.name} · ${native.materialSeeds.length} materials · ${signatures.length} audited closed paths · ${saved.length} characters`);
} finally { await harness.close(); }
