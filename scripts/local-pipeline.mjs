import {spawnSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {access,chmod,copyFile,lstat,mkdir,open,readFile,readdir,unlink,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import https from 'node:https';
import dotenv from 'dotenv';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const LOCAL=path.join(ROOT,'.local');
const ENV_FILE=path.join(LOCAL,'runtime.env');
const STATE_FILE=path.join(LOCAL,'deployment.json');
const PROJECT='jokito-local';
const SOURCE_FILES=['Dockerfile','.dockerignore','.gitattributes','package.json','package-lock.json','tsconfig.json','main.ts','chat.ts','search.ts',
    'generate-embeddings.ts','Carta de Alta Cocina Peruana.pdf','compose.ci.yaml','compose.local.yaml','src','public','sql','tests','scripts','infra','.githooks'];
const hash=value=>createHash('sha256').update(value).digest('hex');
export function inside(root,target) {
    const absolute=path.resolve(target),relative=path.relative(path.resolve(root),absolute);
    if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Path is outside its workspace: '+target);
    return absolute;
}
const exists=async file=>access(file).then(()=>true,()=>false);
export function sourceAllowed(relative) {
    const parts=relative.replaceAll('\\','/').split('/');
    if(parts.some(part=>['.git','.local','.tmp','node_modules','dist'].includes(part)||part==='.env'||part.startsWith('.env.')||/\.(env|dump|key|pem|log)$/i.test(part)))return false;
    return SOURCE_FILES.some(entry=>relative.replaceAll('\\','/')===entry||relative.replaceAll('\\','/').startsWith(entry+'/'));
}
async function sourceFiles(root,directory=root) {
    const result=[];
    for(const entry of await readdir(directory,{withFileTypes:true})) {
        const absolute=path.join(directory,entry.name),relative=path.relative(root,absolute).replaceAll('\\','/');
        if(!sourceAllowed(relative))continue;
        if(entry.isSymbolicLink())throw Error('Source symlinks are not accepted: '+relative);
        if(entry.isDirectory())result.push(...await sourceFiles(root,absolute));
        else if(entry.isFile())result.push(relative);
    }
    return result.sort();
}
export async function copySource(from,to) {
    await mkdir(to,{recursive:true});
    for(const relative of await sourceFiles(from)) {
        const destination=inside(to,path.join(to,relative));
        await mkdir(path.dirname(destination),{recursive:true});
        await copyFile(path.join(from,relative),destination);
    }
}
export async function describeSource(root) {
    const files=[],migrations={};
    for(const file of await sourceFiles(root)) {
        const bytes=await readFile(path.join(root,file));
        files.push({path:file,sha256:hash(bytes)});
        if(file.startsWith('sql/')&&file.endsWith('.sql'))migrations[path.basename(file)]=hash(bytes.toString('utf8').replace(/\r\n/g,'\n'));
    }
    return {digest:hash(JSON.stringify(files)),files,migrations};
}
export function rollbackCompatible(applied,target) {
    return applied.every(row=>target?.migrations?.[row.version]===row.checksum);
}
async function json(file,fallback=null){return exists(file).then(found=>found?readFile(file,'utf8').then(JSON.parse):fallback);}
async function saveJson(file,value) {
    // Write a complete state file and atomically replace only this named file.
    const temporary=inside(LOCAL,file+'.'+randomUUID()+'.tmp');
    await writeFile(temporary,JSON.stringify(value,null,2)+'\n');
    const {rename}=await import('node:fs/promises');
    await rename(temporary,inside(LOCAL,file));
}
function run(command,args,{capture=false,env={},timeout=900000,allowed=[0]}={}) {
    const result=spawnSync(command,args,{cwd:ROOT,env:{...process.env,...env},encoding:'utf8',
        stdio:capture?'pipe':'inherit',timeout,maxBuffer:16*1024*1024,windowsHide:true});
    if(result.error)throw result.error;
    if(!allowed.includes(result.status))throw Error(command+' failed ('+result.status+').'+(capture?' '+(result.stderr||'').trim():''));
    return (result.stdout||'').trim();
}
function git(args,options={}){return run('git',args,{capture:true,...options});}
async function doctor() {
    if(Number(process.versions.node.split('.')[0])<22)throw Error('Node.js 22.15 or later is required.');
    if(process.env.DOCKER_HOST&&!/^(unix|npipe):\/\//.test(process.env.DOCKER_HOST))throw Error('Use a local Docker engine; remote DOCKER_HOST is not accepted.');
    try {
        const endpoint=run('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{capture:true,timeout:15000});
        if(!/^(unix|npipe):\/\//.test(endpoint))throw Error('Use a local Docker context.');
        if(run('docker',['info','--format','{{.OSType}}'],{capture:true,timeout:20000})!=='linux')throw Error('Switch Docker to Linux containers.');
        run('docker',['compose','version'],{capture:true,timeout:15000});
    }catch(error){throw Error('Docker is not ready. Start Docker Desktop with Linux containers. '+error.message);}
}
async function configuration(requireOpenAI=false) {
    if(!await exists(ENV_FILE))throw Error('Run npm run local:setup first.');
    const config=dotenv.parse(await readFile(ENV_FILE));
    for(const field of ['STAGE_DB_PASSWORD','SESSION_SECRET','ADMIN_TOKEN',...(requireOpenAI?['OPENAI_API_KEY']:[])])if(!config[field])throw Error('Complete '+field+' in .local/runtime.env.');
    for(const field of ['STAGE_DB_PASSWORD','SESSION_SECRET','ADMIN_TOKEN'])if(!/^[a-f0-9]{64}$/.test(config[field]))throw Error(field+' must retain its generated 64-character hexadecimal value.');
    if(!/^\d+$/.test(config.LOCAL_HTTPS_PORT)||Number(config.LOCAL_HTTPS_PORT)<1024||Number(config.LOCAL_HTTPS_PORT)>65535)throw Error('LOCAL_HTTPS_PORT must be between 1024 and 65535.');
    return config;
}
function compose(file,project,env,args,options={}) {
    return run('docker',['compose','--project-name',project,'--project-directory',path.dirname(file),'--env-file',ENV_FILE,'-f',file,...args],{env,...options});
}
const localCompose=(env,args,options={})=>compose(env.LOCAL_COMPOSE_FILE||path.join(ROOT,'compose.local.yaml'),PROJECT,env,args,options);
function deploymentEnv(config,release) {
    return {...config,LOCAL_ENV_FILE:ENV_FILE,JOKITO_IMAGE:release?.image||'jokito-local:not-deployed',
        LOCAL_HTTPS_HOST:release?.httpsHost||'localhost',
        LOCAL_COMPOSE_FILE:release?path.join(release.directory,'compose.local.yaml'):path.join(ROOT,'compose.local.yaml')};
}
async function hookInstall() {
    const previous=git(['config','--local','--get','core.hooksPath'],{allowed:[0,1]});
    if(previous&&previous!=='.githooks')throw Error('Existing core.hooksPath is '+previous+'. Keep your hooks and integrate .githooks/post-commit explicitly.');
    await chmod(path.join(ROOT,'.githooks','post-commit'),0o755);
    git(['config','--local','core.hooksPath','.githooks']);
    const branch=git(['config','--local','--get','jokito.deployBranch'],{allowed:[0,1]});
    if(!branch)git(['config','--local','jokito.deployBranch','deploy-local']);
    console.log('Post-commit installed. Automatic deployments are limited to branch '+(branch||'deploy-local')+'.');
}
async function setup() {
    await mkdir(LOCAL,{recursive:true});
    if(!await exists(ENV_FILE)) {
        const dev=await exists(path.join(ROOT,'.env'))?dotenv.parse(await readFile(path.join(ROOT,'.env'))):{};
        const values={LOCAL_HTTPS_PORT:'8443',STAGE_DB_PASSWORD:randomBytes(32).toString('hex'),SESSION_SECRET:randomBytes(32).toString('hex'),
            ADMIN_TOKEN:randomBytes(32).toString('hex'),OPENAI_API_KEY:process.env.OPENAI_API_KEY||dev.OPENAI_API_KEY||'',CHAT_MODEL:dev.CHAT_MODEL||'gpt-4o-mini'};
        if(Object.values(values).some(value=>/[\r\n]/.test(value)))throw Error('Environment values must be single-line.');
        await writeFile(ENV_FILE,Object.entries(values).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o600,flag:'wx'});
        console.log('Created .local/runtime.env with independent deployment credentials.');
    } else console.log('Preserved existing .local/runtime.env.');
    await configuration();await hookInstall();
}
async function snapshot(worktree) {
    const directory=inside(LOCAL,path.join(LOCAL,'sources',randomUUID()));
    await mkdir(directory,{recursive:true});
    const revision=git(['rev-parse','HEAD']);
    if(worktree)await copySource(ROOT,directory);
    else {
        const tracked=git(['ls-tree','-r','--name-only',revision]).split('\n').filter(sourceAllowed);
        if(!tracked.includes('Dockerfile')||!tracked.includes('compose.ci.yaml'))throw Error('Commit the pipeline files before using automatic deployment.');
        const archive=inside(LOCAL,directory+'.tar');
        git(['archive','--format=tar','--output',archive,revision,'--',...tracked]);
        run('tar',['-xf',archive,'-C',directory]);
    }
    const manifest=await describeSource(directory);
    const id=revision.slice(0,12)+'-'+manifest.digest.slice(0,12);
    return {...manifest,id,revision,source:worktree?'worktree':'commit',directory,image:'jokito-local:'+id,httpsHost:'127.0.0.1',
        testImage:'jokito-local:'+id+'-tests',createdAt:new Date().toISOString()};
}
async function verifyRelease(release,config) {
    const label='org.opencontainers.image.revision='+release.revision;
    console.log('Building immutable source '+release.id+' ('+release.source+').');
    run('docker',['build','--target','test','--label',label,'--tag',release.testImage,release.directory]);
    run('docker',['build','--target','runtime','--label',label,'--tag',release.image,release.directory]);
    const project='jokito-ci-'+randomUUID().replaceAll('-','').slice(0,12);
    const env={...config,LOCAL_ENV_FILE:ENV_FILE,JOKITO_IMAGE:release.image,CI_TEST_IMAGE:release.testImage};
    const file=path.join(release.directory,'compose.ci.yaml');
    try {
        console.log('Running isolated PostgreSQL tests and runtime smoke test.');
        compose(file,project,env,['run','--rm','-T','tests']);
    }catch(error){
        compose(file,project,env,['logs','--no-color','--tail','50','app','migrate'],{allowed:[0,1]});throw error;
    }finally{
        // Only this unique CI project is removed. PostgreSQL uses tmpfs, not a persistent volume.
        compose(file,project,env,['down','--remove-orphans'],{allowed:[0,1]});
    }
    release.imageId=run('docker',['image','inspect','--format','{{.Id}}',release.image],{capture:true});
    release.verifiedAt=new Date().toISOString();
    await mkdir(path.join(LOCAL,'releases'),{recursive:true});
    await saveJson(path.join(LOCAL,'releases',release.id+'.json'),release);
    console.log('Verified runtime image '+release.imageId+'.');
}
async function appliedMigrations(env) {
    const table=localCompose(env,['exec','-T','postgres','psql','-U','jokito','-d','jokito_local','-Atc',"SELECT to_regclass('public.schema_migrations') IS NOT NULL"],{capture:true});
    if(table!=='t')return [];
    const rows=localCompose(env,['exec','-T','postgres','psql','-U','jokito','-d','jokito_local','-Atc',
        "SELECT COALESCE(json_agg(x),'[]'::json) FROM (SELECT version,checksum FROM schema_migrations ORDER BY version) x"],{capture:true});
    return JSON.parse(rows);
}
async function backup(env,release) {
    const name=new Date().toISOString().replace(/[:.]/g,'-')+'-'+release.id+'.dump';
    const destination=inside(LOCAL,path.join(LOCAL,'backups',name));
    await mkdir(path.dirname(destination),{recursive:true});
    localCompose(env,['exec','-T','postgres','pg_dump','-U','jokito','-d','jokito_local','-Fc','-f','/tmp/'+name]);
    localCompose(env,['exec','-T','postgres','pg_restore','--list','/tmp/'+name],{capture:true});
    localCompose(env,['cp','postgres:/tmp/'+name,destination]);
    if((await lstat(destination)).size<1)throw Error('Empty backup; deployment cancelled.');
    localCompose(env,['exec','-T','postgres','rm','--','/tmp/'+name]);
    console.log('Database backup: '+path.relative(ROOT,destination));
    return destination;
}
async function certificate(env) {
    const file=path.join(LOCAL,'tls','root.crt');await mkdir(path.dirname(file),{recursive:true});
    for(let attempt=0;attempt<20;attempt++) {
        try {localCompose(env,['cp','proxy:/data/caddy/pki/authorities/local/root.crt',file],{capture:true});return file;}
        catch{await new Promise(resolve=>setTimeout(resolve,500));}
    }
    throw Error('Caddy did not create its local certificate authority.');
}
function getSecure(url,ca) {
    return new Promise((resolve,reject)=>{
        const request=https.get(url,{ca,timeout:5000},response=>{
            const chunks=[];response.on('data',chunk=>chunks.push(chunk));
            response.on('end',()=>resolve({status:response.statusCode,body:Buffer.concat(chunks).toString('utf8')}));
        });
        request.on('timeout',()=>request.destroy(Error('HTTPS probe timed out')));request.on('error',reject);
    });
}
async function probe(env) {
    const ca=await readFile(await certificate(env)),origin='https://'+env.LOCAL_HTTPS_HOST+':'+env.LOCAL_HTTPS_PORT;
    let failure;
    for(let attempt=0;attempt<30;attempt++) {
        try {
            const health=await getSecure(origin+'/health',ca),page=await getSecure(origin+'/',ca);
            if(health.status!==200||JSON.parse(health.body).status!=='ok'||page.status!==200||!page.body.includes('chatForm'))throw Error('HTTPS deployment probe failed.');
            console.log('HTTPS and database verified: '+origin);return;
        }catch(error){failure=error;await new Promise(resolve=>setTimeout(resolve,1000));}
    }
    throw failure;
}
async function deploy(release,config) {
    const state=await json(STATE_FILE,{});
    const env=deploymentEnv(config,release);
    if(!release.verifiedAt)throw Error('Deployments require a verified image.');
    if(run('docker',['image','inspect','--format','{{.Id}}',release.image],{capture:true})!==release.imageId)throw Error('Verified image tag changed; refusing deployment.');
    localCompose(env,['up','-d','--wait','--wait-timeout','120','postgres']);
    const dump=await backup(env,release);
    try {
        localCompose(env,['stop','app']);
        localCompose(env,['run','--rm','--no-deps','-T','app','npm','run','db:migrate']);
        localCompose(env,['up','-d','--wait','--wait-timeout','120','app','proxy']);
        await probe(env);
        await saveJson(STATE_FILE,{current:release,previous:state.current||null,backup:dump,deployedAt:new Date().toISOString()});
    }catch(error){
        console.error('Deployment failed; evaluating recovery.');
        const applied=await appliedMigrations(env);
        if(state.current&&rollbackCompatible(applied,state.current)) {
            const previousEnv=deploymentEnv(config,state.current);
            localCompose(previousEnv,['up','-d','--wait','--wait-timeout','120','app','proxy']);await probe(previousEnv);
            console.error('Previous application image recovered; deployment state was not promoted.');
        } else {
            localCompose(env,['stop','app'],{allowed:[0,1]});
            console.error('Automatic image recovery is unavailable: no previous release or schema changed. Backup preserved at '+path.relative(ROOT,dump)+'.');
        }
        throw error;
    }
}
async function rollback(config) {
    const state=await json(STATE_FILE);if(!state?.previous)throw Error('There is no previous verified release.');
    const env=deploymentEnv(config,state.current);
    localCompose(env,['up','-d','--wait','--wait-timeout','120','postgres']);
    if(!rollbackCompatible(await appliedMigrations(env),state.previous))throw Error('The previous image does not match the applied migrations. Restore a reviewed database backup instead.');
    await deploy(state.previous,config);
}
async function trust(config) {
    if(process.platform!=='win32')throw Error('Import .local/tls/root.crt into your user/browser trust store explicitly.');
    const state=await json(STATE_FILE);if(!state?.current)throw Error('Deploy first to generate the certificate.');
    const env=deploymentEnv(config,state.current);
    const file=await certificate(env);
    console.log('Installing this local Caddy root in the current Windows user trust store.');
    run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        "Import-Certificate -FilePath '"+file.replaceAll("'","''")+"' -CertStoreLocation 'Cert:\\CurrentUser\\Root' | Select-Object Subject,Thumbprint"]);
}
async function acquireLock() {
    const file=path.join(LOCAL,'pipeline.lock');
    try {
        const handle=await open(file,'wx');await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
        return async()=>{await handle.close();await unlink(file);};
    }catch(error){if(error.code==='EEXIST')throw Error('Another pipeline holds .local/pipeline.lock. If it crashed, verify that its PID is no longer running before removing that file.');throw error;}
}
export async function main(args=process.argv.slice(2)) {
    const command=args[0];
    if(args.includes('--from-hook')) {
        const branch=git(['symbolic-ref','--quiet','--short','HEAD'],{allowed:[0,1]});
        const configured=git(['config','--get','jokito.deployBranch'],{allowed:[0,1]})||'deploy-local';
        if(branch!==configured)return;
    }
    if(command==='setup'){await setup();return;}
    if(command==='hooks'){await hookInstall();return;}
    if(!['ci','deploy','rollback','status','stop','trust','logs'].includes(command)) {
        console.log('Usage: node scripts/local-pipeline.mjs setup|ci|deploy|rollback|status|stop|trust|logs [--worktree]');return;
    }
    const config=await configuration(['deploy','rollback'].includes(command));await doctor();
    if(command==='status') {
        const state=await json(STATE_FILE,{});
        localCompose(deploymentEnv(config,state.current),['ps']);
        console.log('Current release: '+(state.current?.id||'none')+'; previous: '+(state.previous?.id||'none'));return;
    }
    if(command==='trust'){await trust(config);return;}
    if(command==='logs') {
        const state=await json(STATE_FILE,{});
        localCompose(deploymentEnv(config,state.current),['logs','--tail','100',...(args.includes('--follow')?['--follow']:[])]);return;
    }
    const releaseLock=await acquireLock();
    try {
        if(command==='stop') {
            const state=await json(STATE_FILE,{});
            localCompose(deploymentEnv(config,state.current),['stop']);return;
        }
        if(command==='rollback'){await rollback(config);return;}
        const release=await snapshot(args.includes('--worktree'));
        await verifyRelease(release,config);
        if(command==='deploy')await deploy(release,config);
    }finally{await releaseLock();}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
    main().catch(error=>{console.error('Local pipeline:',error.message);process.exitCode=1;});
}
