const clubs = ['edtech','agency','seo','ai','sales','b2b'];
const concise = value => typeof value === 'string' ? value.trim().slice(0,1200) : '';
export async function previousProfile(kv,id) {
 const records=await Promise.all(clubs.map(club=>kv.get('mod:anketa:'+club+':'+id,'json')));
 const profiles=records.filter(r=>r?.answers&&String(r.tgId)===String(id))
   .sort((a,b)=>Date.parse(b.filledAt)-Date.parse(a.filledAt));
 const out={project:'',issue:'',help:''};
 for(const {answers} of profiles){
   out.project ||= concise(answers.product || answers.background);
   out.issue ||= concise(answers.pain);
   out.help ||= concise(answers.questions);
 }
 if(!out.project || !out.help){
   const rec=await kv.get('networking:reg:networking-2026-12-02:'+id,'json');
   if(rec?.answeredAt && String(rec.tgId)===String(id)){
     out.project ||= concise(rec.answers?.[1]?.answer);
     out.help ||= concise(rec.answers?.[2]?.answer);
   }
 }
 return out;
}
