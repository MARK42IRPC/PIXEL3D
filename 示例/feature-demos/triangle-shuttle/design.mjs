import {writeFileSync} from 'node:fs';
const ops=[];
const mats=[['ceramic','#c3cbd3',.43,.48],['silver','#a5b4c1',.64,.35],['titanium','#788997',.58,.42],['gunmetal','#384956',.56,.49],['carbon','#1a2630',.32,.55],['canopy','#24546c',.7,.17],['cyan','#0a9eae',.35,.36,'#14cef1',1.35],['glassEdge','#517d93',.6,.34],['ivory','#e3e0d4',.32,.48],['copper','#ba8052',.49,.48],['nav','#c2854a',.27,.45,'#eea35b',.4]].map(([name,baseColor,metallic,roughness,emissive,emissiveIntensity])=>({name,baseColor,metallic,roughness,...(emissive?{emissive,emissiveIntensity}:{})}));
const t=(a,b,c,thickness,mat)=>{ const u=b.map((n,i)=>n-a[i]),v=c.map((n,i)=>n-a[i]); if(u.every((n,i)=>n*v[(i+1)%3]===v[i]*u[(i+1)%3])) return; ops.push({op:'triangle',points:[a,b,c],thickness,mat}); };
const q=(a,b,c,d,k,mat)=>{t(a,b,c,k,mat);t(a,c,d,k,mat)};
const box=(a,b,mat)=>ops.push({op:'box',a,b,mat});
const line=(from,to,radius,mat)=>ops.push({op:'line',from,to,radius,mat});
const tube=(base,radius,height,mat,topRadius,innerRadius)=>ops.push({op:'cylinder',axis:2,base,radius,height,mat,...(topRadius!==undefined?{topRadius}:{}),...(innerRadius!==undefined?{innerRadius}:{})});
// Z+ is forward. Six-sided lifting-body sections with sloped ceramic cheeks.
const ring=(z,w,f,shoulder,top,bottom)=>[[-w,-1,z],[-shoulder,top,z],[shoulder,top,z],[w,-1,z],[f,bottom,z],[-f,bottom,z]];
const hull=[ring(-54,6,3,4,3,-4),ring(-41,10,6,5,6,-6),ring(-16,11,7,6,7,-6),ring(5,9,6,4,6,-5),ring(25,7,4,4,4,-4),ring(42,5,3,3,3,-3),ring(57,2,1,1,1,-2),ring(68,1,0,1,0,-1)];
line([0,0,-53],[0,0,68],1,'gunmetal');
const faces=['silver','gunmetal','ceramic','titanium','gunmetal','titanium'];
for(let i=0;i<hull.length-1;i++) for(let j=0;j<6;j++) {const k=(j+1)%6; q(hull[i][j],hull[i][k],hull[i+1][k],hull[i+1][j],3,i>=5&&j<4?'ceramic':faces[j]);}
for(const h of [hull[0],hull.at(-1)]) for(let j=1;j<5;j++) t(h[0],h[j],h[j+1],2,'silver');
// Needle, a continuous dark dorsal spine, and a dark civil cockpit with silver surround.
line([0,0,65],[0,0,72],0,'ivory');
q([-3,7,-43],[3,7,-43],[3,8,4],[-3,8,4],2,'carbon');
q([-3,8,4],[3,8,4],[3,6,20],[-3,6,20],2,'gunmetal');
for(const s of [-1,1]){ line([s*3,8,-37],[s*3,8,1],0,'silver'); }
q([-4,5,22],[4,5,22],[3,7,36],[-3,7,36],2,'titanium');
q([-3,7,24],[3,7,24],[2,8,31],[-2,8,31],2,'canopy');
q([-2,8,31],[2,8,31],[1,6,37],[-1,6,37],2,'canopy');
line([0,8,25],[0,8,32],0,'glassEdge');
line([-3,7,24],[-2,8,31],0,'silver'); line([3,7,24],[2,8,31],0,'silver');
// The primary wings are actual open-centred, triangle-built structural frames.
for(const s of [-1,1]) {
 const P=(x,y,z)=>[s*x,y,z]; const T=(a,b,c,k,m)=>t(P(...a),P(...b),P(...c),k,m);
 const Q=(a,b,c,d,k,m)=>q(P(...a),P(...b),P(...c),P(...d),k,m);
 const L=(a,b,k,m)=>line(P(...a),P(...b),k,m);
 const a=[6,0,43],b=[35,0,4],c=[21,0,-25],d=[8,0,-27];
 const ai=[12,0,27],bi=[27,0,4],ci=[19,0,-16],di=[12,0,-17];
 Q(a,b,bi,ai,4,'ceramic'); Q(b,c,ci,bi,4,'titanium'); Q(c,d,di,ci,4,'silver'); Q(d,a,ai,di,4,'gunmetal');
 Q([9,0,38],[16,0,32],[20,0,22],[14,0,24],3,'titanium');
 Q([22,2,18],[31,2,7],[29,2,4],[24,2,9],1,'ivory');
 Q([30,2,2],[33,2,2],[25,2,-17],[23,2,-15],1,'silver');
 L([13,1,25],[26,1,4],0,'cyan'); L([26,1,4],[19,1,-15],0,'cyan'); L([12,1,-15],[12,1,23],0,'cyan');
 L([10,3,37],[31,3,9],0,'silver'); L([20,3,-22],[12,3,-24],0,'ivory');
 // Swept rear delta: broad skins are built from load-bearing triangles, not box approximations.
 const r=[7,1,-4], u=[18,1,-9], m=[32,2,-32], v=[44,3,-52], w=[42,3,-54], n=[28,2,-47], x=[19,0,-44], y=[7,-1,-49];
 Q(r,u,m,n,4,'silver'); Q(r,n,x,y,4,'titanium'); Q(m,v,w,n,2,'silver');
 T([15,3,-14],[30,4,-33],[25,4,-32],1,'ceramic');
 Q([29,3,-37],[42,4,-51],[41,4,-52],[28,3,-44],1,'ceramic');
 T([10,2,-10],[20,3,-23],[12,2,-39],2,'gunmetal');
 L([19,3,-15],[30,3,-32],0,'titanium'); L([24,3,-33],[29,3,-42],0,'gunmetal');
 L([34,4,-46],[40,4,-50],0,'ivory'); L([41,4,-51],[42,4,-52],0,'nav');
 // Twin tail fins attach along the engine nacelles and lean out under sweep.
 T([13,4,-27],[21,16,-48],[16,4,-53],4,'titanium');
 T([15,5,-34],[21,15,-48],[17,5,-51],2,'ceramic');
 L([19,13,-46],[21,16,-48],0,'silver');
 T([14,4,-35],[20,11,-46],[17,4,-49],2,'gunmetal');
 // Twin induction nacelles, non-weapon transport propulsion; aft face is recessed.
 Q([8,1,-21],[17,1,-29],[18,0,-47],[7,0,-43],4,'gunmetal');
 tube(P(14,0,-58),5,20,'gunmetal',5); tube(P(14,0,-41),5,14,'titanium',2);
 tube(P(14,0,-60),5,4,'silver',5,3.0); tube(P(14,0,-59),3,4,'cyan',3,1.5);
 tube(P(14,0,-57),2.5,2,'carbon');
 for(let z=-53;z<=-37;z+=4){ L([11,4,z],[17,4,z],0,'silver'); }
 L([10,-3,-31],[10,-4,-53],1,'carbon'); L([17,2,-50],[17,1,-32],0,'silver');
 // Small civil identification strips and service panels.
 Q([5,4,11],[7,3,12],[6,3,19],[5,4,19],1,'silver');
 L([5,5,10],[5,5,12],0,'nav');
 for(let j=0;j<4;j++) L([4,8,-22+j*3],[5,8,-22+j*3],0,'ivory');
 L([8,4,-6],[8,4,-12],0,'cyan');
 L([6,-2,31],[6,-2,34],0,'nav');
}
// Trailing trim keel and lower heat shield.
q([-5,-5,18],[5,-5,18],[6,-6,-20],[-6,-6,-20],2,'carbon');
q([-3,-5,-20],[3,-5,-20],[3,-5,-54],[-3,-5,-54],2,'titanium');
for(let z=-44;z<-27;z+=4) line([-3,-6,z],[3,-6,z],0,'gunmetal');
box([-2,7,2],[2,8,4],'silver');
for(let j=0;j<5;j++) box([-1,8,-6-j*3],[1,8,-6-j*3],'titanium');
const dir=new URL('.',import.meta.url);
writeFileSync(new URL('ops.json',dir),JSON.stringify({name:'HALCYON / Civil Orbital Shuttle',materials:mats,ops},null,2));
console.log(`${ops.length} operations; ${ops.filter(o=>o.op==='triangle').length} triangle panels`);
