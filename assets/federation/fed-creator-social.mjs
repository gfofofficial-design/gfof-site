const activity = 'https://galacticfederation.co/alliance-wrong-moon';
const platforms = ['x','telegram','whatsapp','bluesky'];
const segmenter=typeof Intl.Segmenter==='function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;
function excerpt(text,limit) {
  const points=Array.from(text);
  if(points.length<=limit)return text;
  const units=segmenter ? Array.from(segmenter.segment(text),part=>part.segment) : points;
  let result='',size=0;
  for(const unit of units) {
    const next=Array.from(unit).length;
    if(size+next>limit-1)break;
    result+=unit;size+=next;
  }
  return result.trimEnd()+'…';
}
function intent(endpoint,parameters) {
  const url=new URL(endpoint);
  url.search=new URLSearchParams(parameters).toString();
  return url.href;
}
export function socialShareTargets(text) {
  if(typeof text!=='string' || text.length>6000 || !text.trim())return null;
  // Canonical link is supplied separately; avoid duplicating the brief footer.
  const message=text.trim().replaceAll(activity,'').trim();
  if(!message)return null;
  // 120 code points conservatively leave room for X's weighted characters
  // and shortened link. Long proposals remain available through Copy brief.
  return {
    x:intent('https://x.com/intent/tweet',{text:excerpt(message,120),url:activity}),
    telegram:intent('https://t.me/share/url',{text:message,url:activity}),
    whatsapp:intent('https://wa.me/',{text:message+'\n\n'+activity}),
    bluesky:intent('https://bsky.app/intent/compose',{text:excerpt(message,220)+'\n\n'+activity}),
  };
}
export function updateSocialLinks(document,prefix,text) {
  const container=document.getElementById(prefix);
  if(!container)return;
  const targets=socialShareTargets(text);
  for(const platform of platforms) {
    const link=document.getElementById(prefix+'-'+platform);
    if(!link)continue;
    link.removeAttribute('href');
    if(targets) {
      link.href=targets[platform];
      link.target='_blank';
      link.rel='noopener noreferrer';
    }
  }
  container.hidden=!targets;
}
