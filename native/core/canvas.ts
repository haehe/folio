import {buildReadingPlan,computeLayeredLayout,computeBusRoutes,computeLineage,partitionSegmentLinks} from '../../src/core/canvasGraph'
import {resolveNonOverlappingPositions} from '../../src/core/layout'
import {resolveDropFrameId} from '../../src/core/workspace'

// A Sergey stack occupies a single measured rectangle. Redirect endpoints
// on its hidden seams to the visible outer block, never to a stale copy.
function graph(rects:any[],links:any[],frames:any[]){
  const ids=new Map(),roots=new Map(), heights=Object.create(null)
  const items=rects.map(r=>{
    heights[r.id]=r.h
    r.members.forEach(p=>{ids.set(p.sid,r.sid);roots.set(p.id,r.id)})
    return {id:r.id,segmentId:r.sid,x:r.x,y:r.y}
  })
  const edges=links.map(l=>({...l,a:ids.get(l.a),b:ids.get(l.b)})).filter(l=>l.a&&l.b&&l.a!==l.b)
  const zones=frames.map(f=>({...f,memberIds:[...new Set(f.memberIds.map(id=>roots.get(id)).filter(Boolean))]}))
  return {doc:{items,frames:zones} as any,edges,heights}
}
function arrange(rects:any[],links:any[],frames:any[],scope:string,spacing:number){
  const {doc,edges,heights}=graph(rects,links,frames)
  const initial=new Map(doc.items.map(p=>[p.id,{x:p.x,y:p.y}]))
  const base=scope==='avoid'?initial:computeLayeredLayout({...doc,frames:doc.frames.map(f=>({...f,collapsed:false}))},
    edges,heights,scope==='global'?'global':{kind:'cluster',seedPlacementId:scope},spacing,false)
  // Local layout is explicitly confined to the component of the seed.
  const result=scope==='avoid'||scope==='global'?resolveNonOverlappingPositions(doc.items,base,heights,8,8):base
  return Object.fromEntries(result)
}
function routes(rects:any[],links:any[]){
  const {doc,edges,heights}=graph(rects,links,[])
  const positions=new Map(doc.items.map(p=>[p.id,{x:p.x,y:p.y}]))
  return computeBusRoutes(doc,edges,heights,positions).map(r=>({...r,commands:r.path.trim().split(/[\s,]+/)}))
}
function chapters(positions:any[],links:any[],frames:any[],visible:string[]){
  const items=positions.map(p=>({...p,segmentId:p.sid})),keep=new Set(visible)
  const plan=buildReadingPlan({items,frames} as any,links,items.filter(p=>keep.has(p.id)))
  const collect=(list:any[],extra:boolean)=>list.flatMap(b=>b.placements.map((p,i)=>({
    id:p.id,extra,parallel:b.parallel,frameTitle:b.frameTitle,joined:b.isGroup&&i>0
  })))
  return collect(plan.main,false).concat(collect(plan.supplemental,true))
}
function partitions(sid:string,links:any[]){
  const parts=partitionSegmentLinks({links} as any,sid)
  const names={hierarchyUp:'来源',hierarchyDown:'延伸',derivePremise:'承接',deriveConclusion:'推导',parallel:'关联'}
  return Object.keys(names).flatMap(k=>parts[k].map(e=>({...e,relation:names[k],peer:e.a===sid?e.b:e.a})))
}
function collapsed(items:any[],links:any[]){
  const shown=new Set(items.map(p=>p.sid)), hidden=new Set(),counts=Object.create(null)
  const edges=links.filter(l=>shown.has(l.a)&&shown.has(l.b))
  const kids=new Map()
  for(const l of edges)if(l.kind==='derive'||l.kind==='hierarchy'){
    if(!kids.has(l.a))kids.set(l.a,[])
    kids.get(l.a).push(l.b)
  }
  // A cycle must never hide every handle that can expand it.
  const seen=new Set()
  for(const p of items)if(p.collapsed&&!hidden.has(p.sid)&&!seen.has(p.sid)){
    seen.add(p.sid)
    const queue=[p.sid],branch=new Set([p.sid])
    while(queue.length)for(const id of kids.get(queue.pop())||[])if(!branch.has(id)&&!seen.has(id)){
      branch.add(id);hidden.add(id);queue.push(id)
    }
    counts[p.sid]=branch.size-1
  }
  return {hidden:[...hidden],counts,parents:[...kids.keys()]}
}
export const canvas={arrange,routes,chapters,partitions,collapsed,computeLineage,resolveDropFrameId}
