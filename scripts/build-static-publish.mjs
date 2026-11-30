import {cp, lstat, mkdir, mkdtemp, readdir, rename, rm} from 'node:fs/promises';
import {extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const publicDirectories = new Set(['.well-known','adjudication','app','arena','assets','config','docs','journey','lib','record']);
const publicExtensions = new Set(['.html','.css','.js','.mjs','.json','.png','.jpg','.jpeg','.svg','.webp','.gif','.ico','.pdf','.txt','.xml','.md','.webmanifest','.woff','.woff2','.mp4','.mp3','.webm','.ogg','.wav','.ots']);
const rootExtensions = new Set(['.html','.png','.jpg','.jpeg','.svg','.webp','.ico','.pdf','.txt','.xml','.md','.webmanifest']);
const arrivalVideo = 'assets/federation/federation-arrival-20261120.mp4';
const asRehearsalHome = 'workers/creator-budget-review/as-rehearsal-home.html';
// These modules own server cookies, database connections or protected runtime
// construction. Browser modules in lib/ (including the constellation) remain.
const serverLibraryFiles = new Set([
  'lib/alliance-avatar-storage.mjs','lib/alliance-community-http.mjs',
  'lib/alliance-feedback-http.mjs','lib/alliance-member-application.mjs',
  'lib/alliance-member-finite-host.mjs','lib/alliance-member-http.mjs',
  'lib/alliance-member-preview-bundle.mjs','lib/alliance-profile-api.mjs',
  'lib/alliance-profile-removal-api.mjs','lib/alliance-profile-removal-status-api.mjs',
  'lib/alliance-profile-store.mjs','lib/alliance-report-review-http.mjs'
]);

// An explicit static output keeps Netlify's server bundle outside the publish
// directory. Public docs and timestamp evidence remain intentionally available.
export async function buildStaticPublish(root,{requireCanonicalHome=false,asRehearsalPreview=false}={}) {
  root=resolve(root);
  const output=join(root,'dist');
  try { if((await lstat(output)).isSymbolicLink())throw Error('Publish output must not be a symbolic link.'); }
  catch(error) { if(error.code!=='ENOENT')throw error; }
  const stage=await mkdtemp(join(root,'.static-publish-'));
  const copied=[];
  async function copyEntry(relative) {
    const name=relative.split('/').at(-1);
    if(relative==='lib/alliance-avatar-server'||relative==='lib/alliance-avatar-runtime'||serverLibraryFiles.has(relative))return;
    if(asRehearsalPreview&&relative===arrivalVideo)return;
    // Installed server/vendor dependencies are never browser publication inputs.
    if(name==='node_modules')return;
    const source=join(root,relative),stat=await lstat(source);
    if(stat.isSymbolicLink())throw Error('Symbolic links are not allowed in static output: '+relative);
    // Arena publishes only reviewed numbered rules/results HTML, never intake or drafts.
    if(relative.startsWith('arena/')&&!/^arena\/arena-[0-9]{4}-(rules|results)\.html$/.test(relative))return;
    if(name.startsWith('.')&&relative!=='.well-known')return;
    if(stat.isDirectory()) {
      for(const child of (await readdir(source)).sort())await copyEntry(relative+'/'+child);
    } else if(stat.isFile()&&publicExtensions.has(extname(name))) {
      await mkdir(join(stage,relative,'..'),{recursive:true});
      await cp(source,join(stage,relative));copied.push(relative);
    }
  }
  try {
    for(const entry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
      const publicRootFile = entry.isFile() && !entry.name.startsWith('.') &&
        (entry.name === 'sw.js' || rootExtensions.has(extname(entry.name)));
      if (publicDirectories.has(entry.name) || publicRootFile) await copyEntry(entry.name);
    }
    // Deployed builds must never fall back to a legacy root index.
    if(requireCanonicalHome&&!copied.includes('command-preview.html')) {
      throw Error('command-preview.html is required for the site publish build.');
    }
    // The root rewrite and the default index both use the same entry page.
    if(copied.includes('command-preview.html')) {
      if(asRehearsalPreview) {
        const rehearsalHome=join(root,asRehearsalHome);
        if(!(await lstat(rehearsalHome)).isFile())throw Error('The AS rehearsal entry must be a regular file.');
        await cp(rehearsalHome,join(stage,'command-preview.html'));
      }
      await cp(join(stage,'command-preview.html'),join(stage,'index.html'));
      if(!copied.includes('index.html'))copied.push('index.html');
    }
    if (copied.includes('assets/federation/fed-alliance-registry.mjs')) {
      const {stageAllianceProjectPages} = await import('./_shared/alliance-project-pages.mjs');
      copied.push(...await stageAllianceProjectPages(stage));
    }
    await rm(output,{recursive:true,force:true});
    await rename(stage,output);
    return copied;
  } catch(error) { await rm(stage,{recursive:true,force:true});throw error; }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
  const asRehearsalPreview = process.env.CONTEXT === 'deploy-preview' &&
    process.env.REVIEW_ID === '244' && process.env.FEDERATION_AS_REHEARSAL === 'fictional-20261129';
  const files=await buildStaticPublish(root,{requireCanonicalHome:true,asRehearsalPreview});
  console.log('Prepared '+files.length+' public files in dist/.');
  if (asRehearsalPreview) {
    await import('../workers/creator-budget-review/stage-as-rehearsal.mjs');
    console.log('Staged the protected AS rehearsal and both spoken replays.');
    if (process.env.FEDERATION_AS_LIVE_BUILD === 'workers-free-20261130') {
      await import('../workers/creator-budget-review/stage-as-live-trial.mjs');
      console.log('Staged the single-use AS test and immutable deploy binding.');
    }
  }
}
