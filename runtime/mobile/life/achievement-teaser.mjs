// The inference selects a neutral register rather than serializing free-form
// prose into a pre-reveal DTO. Titles and descriptions are checked locally too.
const LINES=Object.freeze({
  en:Object.freeze({warm:'Small steps deserve a moment of kindness.',calm:'Take today at a pace that feels right.',
    playful:'Here is a little cheer for your next step.',steady:'Take it one step at a time. I am rooting for you.'}),
  zh:Object.freeze({warm:'每一小步，都值得好好珍惜。',calm:'照自己的节奏来，今天也不必着急。',
    playful:'给下一小步送上一点加油。',steady:'一步一步来，我会为你加油。'})
});
const allow=new Set(Object.values(LINES).flatMap(Object.values));
export function giftTeaser(register,locale) {
  const lines=LINES[/^zh(?:[-_]|$)/i.test(locale??'')?'zh':'en'];
  return Object.hasOwn(lines,register)?lines[register]:'';
}
const key=x=>typeof x==='string'?x.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,''):'';
export function checkedTeaser(value,wishes){
  if(!allow.has(value))return '';
  const line=key(value);
  for(const wish of wishes) {
    for(const raw of [wish.title??wish.wishTitle,wish.description??wish.wishDescription]){
      const text=key(raw);
      if(text&&(line.includes(text)||text.includes(line)))return '';
    }
  }
  return value;
}
