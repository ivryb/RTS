import {createProceduralRegions} from './proceduralRegions';
import type {MapLayout,MapRequest} from './types';
export type {MapLayout,MapRequest,MapGeneratorId,PlayerCount,Site,Point,TerrainRegion} from './types';
export {createTerrainBiomes} from './biomeRegions';
export type {TerrainBiomes,TerrainBiome} from './biomeRegions';

/** Pure seeded generation. No rendering, browser state, or simulation objects. */
export function generateMapLayout({generator,seed,players}:MapRequest):MapLayout {
  if(!Number.isSafeInteger(seed))throw new RangeError('Seed must be an integer');
  if(generator==='procedural'&&players!==2)throw new RangeError('The saved reference has two players');
  const source=createProceduralRegions(seed,players,generator==='procedural'?'reference':'ridges');
  const {size}=source,{heights,blocked,cells}=source.fields,row=cells+1,step=size/cells;
  const rockEdges=new Float32Array(row*row),regionIds=new Int16Array(row*row);
  for(let i=0;i<heights.length;i++){
    const x=i%row*step-size/2,z=Math.floor(i/row)*step-size/2,edge=source.rockBoundary(x,z);
    rockEdges[i]=Number.isFinite(edge)?edge:-100;
    regionIds[i]=source.regionAt(x,z);
  }
  return {generator,seed,playerCount:players,size,cells,heights,blocked,rockEdges,regions:source.regions,regionIds,sites:source.sites,
    ramps:source.ascents.map(({a,b,width,height})=>({a,b,width,height})),focus:source.focus,
    bypassRadius:source.bypassRadius,description:source.layout};
}
