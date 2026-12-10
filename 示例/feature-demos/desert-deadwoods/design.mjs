import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url));
const materials = [
  ['heart','#554035',.92,.10], ['bark','#786052',.91,.14], ['aged','#967f68',.85,.12],
  ['sunwood','#b39a7d',.87,.09], ['bleach','#cbb696',.85,.08], ['grain','#66544a',.91,.08],
  ['break','#a48763',.84,.11],
].map(([name,baseColor,roughness,value]) => ({name,baseColor,roughness,randomization:{value,hue:.022,saturation:.045}}));
// Each row: radius, taper-tip radius, material, ordered local control points, optional aspect.
const trees = [
{ id:'01-dry-fork', title:'DRY FORK', subtitle:'A tall fork with an open, broken crown', base:[0,0,0],
  main:[
  [5,2,'bark',[[0,0,0],[-1,7,0],[0,15,0],[-1,23,1],[-4,30,2],[-6,34,1]],.77],
  [4,0,'aged',[[0,13,0],[4,20,0],[7,25,1],[9,34,1],[13,38,0]],.78],
  [3,0,'sunwood',[[-1,23,1],[-7,28,1],[-12,30,0],[-16,35,0]],.76],
  [2,0,'aged',[[7,25,1],[12,27,1],[16,31,-1],[18,34,-3]],.74],
  [2,0,'bark',[[0,11,0],[-3,15,-5],[-7,20,-8],[-9,23,-11]],.82],
  [1,0,'bleach',[[-12,30,0],[-15,30,3],[-19,32,4]]], [1,0,'aged',[[9,34,1],[5,37,4],[4,40,4]]],
  [1,0,'sunwood',[[16,31,-1],[17,34,3],[19,36,5]]], [1,0,'aged',[[-7,20,-8],[-11,20,-12],[-15,21,-12]]],
  [2,0,'heart',[[-1,6,3],[-1,12,3],[0,16,3],[-1,19,4]],.55],
  [1,0,'bleach',[[-6,32,1],[-7,34,1],[-6,35,1]]],
  ], roots:[[12,4],[-13,2],[2,-12],[-5,-8],[4,10]] },
{ id:'02-wind-bent', title:'WIND BENT', subtitle:'A low, asymmetric tree shaped by wind', base:[64,0,0],
  main:[
  [5,0,'bark',[[0,0,0],[-2,6,0],[-3,11,0],[1,17,0],[8,21,1],[17,23,0],[27,26,-1]],.81],
  [3,0,'aged',[[1,17,0],[6,26,1],[11,30,1],[20,34,2],[29,36,5]],.77],
  [2,0,'sunwood',[[8,21,1],[14,19,3],[21,18,6],[29,20,9],[34,23,10]],.57],
  [2,0,'aged',[[17,23,0],[20,28,-3],[27,30,-6],[32,32,-9]],.75],
  [2,0,'bark',[[-3,11,0],[-4,14,-4],[-3,17,-10],[3,22,-14]],.8],
  [1,0,'sunwood',[[20,34,2],[23,38,4],[29,40,3]]], [1,0,'aged',[[21,18,6],[24,16,9],[30,17,13]]],
  [1,0,'bleach',[[27,30,-6],[28,34,-6],[35,36,-7]]], [1,0,'aged',[[-3,17,-10],[1,16,-13],[6,17,-16]]],
  [1,0,'heart',[[0,2,3],[-2,7,3],[-2,12,3],[0,15,2]],.64],
  ], roots:[[-13,1],[-9,-8],[9,8],[12,-2],[-3,10]] },
{ id:'03-hollow-stump', title:'HOLLOW STUMP', subtitle:'A shattered stump with an open heartwood split', base:[136,0,0],
  main:[
  [6,3,'heart',[[0,0,0],[0,4,0],[-1,8,0],[-1,13,0]],.85],
  [4,1,'bark',[[-3,2,1],[-5,8,1],[-6,14,2],[-5,21,2],[-6,27,2]],.78],
  [4,1,'aged',[[3,2,0],[5,7,1],[6,13,1],[7,20,2],[7,24,3]],.75],
  [3,1,'bark',[[0,5,-3],[0,11,-5],[1,16,-5],[2,23,-4]],.74],
  [2,0,'sunwood',[[-6,14,2],[-9,16,1],[-12,15,-1],[-16,16,-3]],.71],
  [2,0,'bark',[[6,13,1],[10,15,-1],[14,16,-5],[16,19,-6]],.67],
  [2,0,'aged',[[1,7,4],[0,11,5],[-2,14,6],[-3,16,6]],.8],
  [1,0,'bleach',[[-6,22,2],[-6,26,2],[-7,28,2]]], [1,0,'bleach',[[7,20,2],[7,23,3],[8,25,3]]],
  [1,0,'break',[[2,20,-4],[2,23,-4],[3,24,-4]]], [1,0,'sunwood',[[10,15,-1],[12,13,0],[15,14,2]]],
  ], roots:[[-14,3],[15,3],[-10,-11],[8,-12],[3,12],[-7,10]] },
{ id:'04-twisted-hook', title:'TWISTED HOOK', subtitle:'A sinuous spine and a downward hook', base:[0,0,67],
  main:[
  [5,0,'bark',[[0,0,0],[2,6,1],[8,13,0],[9,20,-2],[5,27,-3],[-2,30,-2],[-8,28,0],[-12,22,1]],.8],
  [3,0,'aged',[[9,20,-2],[13,24,-5],[13,31,-6],[10,37,-5],[5,41,-2]],.73],
  [3,0,'aged',[[8,13,0],[11,16,3],[17,17,6],[20,15,6]],.7],
  [2,0,'aged',[[5,27,-3],[6,30,3],[3,33,6],[-3,35,7]],.73],
  [2,0,'bark',[[2,6,1],[-2,11,2],[-7,16,4],[-14,19,5]],.83],
  [1,0,'bleach',[[-8,28,0],[-12,27,-2],[-16,26,-4]]], [1,0,'aged',[[13,31,-6],[15,34,-7],[19,36,-9]]],
  [1,0,'sunwood',[[17,17,6],[19,20,8],[25,20,9]]], [1,0,'aged',[[-7,16,4],[-9,15,8],[-12,18,11]]],
  [1,0,'grain',[[2,6,4],[5,10,4],[9,16,2],[10,21,1],[9,24,0]]],
  ], roots:[[-11,0],[10,8],[1,-13],[11,-7],[-6,10]] },
{ id:'05-salt-antler', title:'SALT ANTLER', subtitle:'Sun-bleached, multi-pronged skeleton', base:[64,0,67],
  main:[
  [4,0,'aged',[[0,0,0],[0,6,0],[-1,12,-1],[0,18,-2],[1,25,-4],[0,34,-4]],.77],
  [3,0,'sunwood',[[-1,10,-1],[-5,16,-1],[-11,20,-1],[-16,26,0],[-18,34,2],[-19,38,2]],.76],
  [3,0,'aged',[[0,15,-1],[6,18,0],[12,22,1],[17,28,3],[20,36,2]],.66],
  [2,0,'bleach',[[-11,20,-1],[-9,27,0],[-8,33,2],[-10,37,3]],.7],
  [2,0,'sunwood',[[12,22,1],[11,27,3],[10,32,4],[12,35,5]],.72],
  [2,0,'sunwood',[[1,25,-4],[4,30,-7],[5,38,-7],[8,41,-7]],.72],
  [2,0,'aged',[[-5,16,-1],[-7,18,-6],[-8,21,-10],[-5,25,-14]],.72],
  [1,0,'bleach',[[17,28,3],[22,30,6],[26,34,6]]], [1,0,'sunwood',[[-16,26,0],[-20,27,4],[-24,31,5]]],
  [1,0,'grain',[[0,1,2],[-1,6,2],[-1,11,2],[1,17,0]]],
  ], roots:[[-10,3],[10,1],[2,-11],[-8,-8],[1,9]] },
{ id:'06-dune-crawler', title:'DUNE CRAWLER', subtitle:'Low exposed roots and a sprawling scrub crown', base:[136,0,67],
  main:[
  [5,1,'bark',[[0,0,0],[0,5,0],[-3,10,2],[-7,13,3],[-12,15,3],[-20,17,2]],.79],
  [4,0,'aged',[[0,5,0],[5,9,1],[11,11,1],[17,14,2],[23,17,3],[25,21,4]],.66],
  [3,0,'sunwood',[[-3,10,2],[-5,14,-2],[-7,19,-4],[-10,23,-7],[-14,24,-8]],.7],
  [2,0,'bark',[[5,9,1],[10,9,-2],[17,11,-7],[23,16,-9]],.75],
  [2,0,'aged',[[-12,15,3],[-16,17,6],[-19,21,8],[-24,23,9]],.75],
  [2,0,'sunwood',[[17,14,2],[16,18,5],[18,23,7],[22,27,8]],.79],
  [1,0,'bleach',[[11,11,1],[13,13,5],[12,16,7]]], [1,0,'sunwood',[[-19,21,8],[-21,22,12],[-25,23,14]]],
  [1,0,'aged',[[-10,23,-7],[-8,24,-9],[-8,27,-10]]], [1,0,'sunwood',[[17,11,-7],[18,11,-11],[22,12,-14]]],
  [1,0,'grain',[[0,3,3],[-3,8,4],[-7,11,6],[-12,13,6]]],
  ], roots:[[-19,-1],[-11,-11],[17,-1],[13,-10],[3,13],[-8,11]] },
];
const round = p => p.map(Math.round);
function treeOps(t, base, i) {
  function curve([radius,endRadius,mat,points,aspect],kind='curve',interpolation='ease-in') {
    return {op:'curve',type:'catmull-rom',points:points.map(p=>p.map((n,j)=>n+base[j])),radius,endRadius,interpolation,section:aspect ? 'ellipse' : 'circle',...(aspect ? {aspect}:{}),mat,captureLabel:kind};
  }
  const roots=t.roots.map(([x,z],j)=>[j<2?3:2,0,j%3===1?'heart':'bark',[[0,3+(j%2),0],round([x*.26,2.5,z*.26]),round([x*.62,j<2?1:0,z*.62]),[x,0,z]],j<2?.65:.74]);
  const rootOps=roots.map(r=>curve(r,'Exposed root','smoothstep'));
  return [...rootOps, ...t.main.map((r,j)=>curve(r,j===0?'Trunk':'Branch / detail',j===0?'linear':j%4===0?'ease-out':'ease-in'))];
}
const individual = trees.map((t,i)=>({id:t.id,title:t.title,subtitle:t.subtitle,ops:treeOps(t,[0,0,0],i)}));
const name = 'Desert Deadwoods • Six silhouettes';
const recipes = fileURLToPath(new URL('./recipes/', import.meta.url));
mkdirSync(recipes, { recursive: true });
writeFileSync(here+'catalog.json',JSON.stringify(trees.map(({id,title,subtitle,base})=>({id,title,subtitle,base})),null,2));
for (const t of individual) writeFileSync(recipes+t.id+'.ops.json',JSON.stringify({name:t.title,materials,ops:t.ops},null,2));
for (const [i,t] of trees.entries()) writeFileSync(recipes+`stage-${i+1}.json`, JSON.stringify({name,materials: i===0?materials:[],ops:treeOps(t,t.base,i)},null,2));