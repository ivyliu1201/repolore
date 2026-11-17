import {test, expect} from '../runtime.mjs';

test('F03 source requests coalesce, cache by commit and recover after failure or navigation', async ({page}) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const {createApi}=await import('/modules/api.js');
    const original=window.fetch;
    let calls=0, fail=false, wrong=false;
    window.fetch=async (url,options) => {
      if (!String(url).startsWith('/api/source?')) return original(url,options);
      calls++;
      await new Promise(r=>setTimeout(r,20));
      const params=new URL(url,location.origin).searchParams;
      return new Response(JSON.stringify(fail?{error:'retry'}:{text:'immutable source',call:calls,
        commit:wrong?'wrong':params.get('commit'),path:params.get('path'),start:Number(params.get('start'))}),{status:fail?503:200});
    };
    try {
      const {api,cancelPending}=createApi({applyProject(){},getSession:()=> 'session'});
      const path='/api/source?commit=one&path=a.py&start=1&end=3';
      const [a,b]=await Promise.all([api(path),api(path)]);
      a.text='mutated caller';
      const c=await api(path);
      const shared={calls,b:b.text,c:c.text};
      await api(path.replace('one','two'));
      const versions=calls;
      cancelPending();
      fail=true;
      await api(path).catch(()=>{});
      fail=false;
      await api(path);
      const recovered=calls;
      wrong=true;
      await api(path+'&invalid=1');
      wrong=false;
      const repaired=await api(path+'&invalid=1');
      const mismatchRetried=calls===recovered+2 && repaired.commit==='one';
      for(let i=0;i<65;i++) await api(path+'&extra='+i);
      const before=calls;
      await api(path);
      return {shared,versions,recovered,mismatchRetried,evicted:calls===before+1};
    } finally {window.fetch=original;}
  });
  expect(result).toEqual({shared:{calls:1,b:'immutable source',c:'immutable source'},versions:2,recovered:4,mismatchRetried:true,evicted:true});
});
