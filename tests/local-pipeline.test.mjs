import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {inside,sourceAllowed,copySource,describeSource,rollbackCompatible} from '../scripts/local-pipeline.mjs';

const temporary=fileURLToPath(new URL('../.tmp/pipeline-tests/',import.meta.url));
async function fixture(t) {
    await mkdir(temporary,{recursive:true});
    const directory=await mkdtemp(path.join(temporary,'case-'));
    t.after(async()=>{
        const target=inside(temporary,directory);
        assert.notEqual(target,path.resolve(temporary));
        await rm(target,{recursive:true,force:true});
    });
    return directory;
}
test('source snapshot excludes development credentials, private state, dumps and host dependencies',async t=>{
    const source=await fixture(t),destination=await fixture(t);
    for(const folder of ['src','src/private','.local','node_modules','sql'])await mkdir(path.join(source,folder),{recursive:true});
    for(const file of ['.env','.local/runtime.env','src/private/.env.production','src/private/production.env','src/private/key.pem','node_modules/secret.js'])await writeFile(path.join(source,file),'private');
    await writeFile(path.join(source,'src','main.ts'),'export const ready=true;');
    await writeFile(path.join(source,'package.json'),'{}');
    await copySource(source,destination);
    const manifest=await describeSource(destination);
    assert.deepEqual(manifest.files.map(file=>file.path),['package.json','src/main.ts']);
    assert.ok(manifest.files.every(file=>sourceAllowed(file.path)));
    assert.equal(await readFile(path.join(destination,'src','main.ts'),'utf8'),'export const ready=true;');
});
test('release identity changes with actual source bytes and SQL checksums normalize Windows line endings',async t=>{
    const source=await fixture(t);await mkdir(path.join(source,'sql'));
    await writeFile(path.join(source,'sql','schema.sql'),'SELECT 1;\r\n');
    const windows=await describeSource(source);
    await writeFile(path.join(source,'sql','schema.sql'),'SELECT 1;\n');
    const linux=await describeSource(source);
    assert.equal(windows.migrations['schema.sql'],linux.migrations['schema.sql']);
    assert.notEqual(windows.digest,linux.digest);
    await writeFile(path.join(source,'sql','schema.sql'),'SELECT 2;\n');
    assert.notEqual(linux.migrations['schema.sql'],(await describeSource(source)).migrations['schema.sql']);
});
test('automatic rollback requires every applied migration to exist unchanged in the old image',()=>{
    const target={migrations:{'schema.sql':'a','upgrade.sql':'b'}};
    assert.equal(rollbackCompatible([{version:'schema.sql',checksum:'a'}],target),true);
    assert.equal(rollbackCompatible([{version:'schema.sql',checksum:'changed'}],target),false);
    assert.equal(rollbackCompatible([{version:'new.sql',checksum:'c'}],target),false);
    assert.equal(rollbackCompatible([{version:'schema.sql',checksum:'a'}],null),false);
});
test('filesystem operations reject traversal outside their explicit workspace',()=>{
    assert.throws(()=>inside(temporary,path.join(temporary,'..','outside')),/outside/);
    assert.equal(inside(temporary,path.join(temporary,'safe')),path.resolve(temporary,'safe'));
});
test('a real Git commit triggers the hook only on deploy-local, without touching the project history',async t=>{
    const directory=await fixture(t),log=path.join(directory,'invocations.log');
    await mkdir(path.join(directory,'.githooks'));await mkdir(path.join(directory,'scripts'));
    const hook=path.join(directory,'.githooks','post-commit');
    const hookBytes=await readFile(new URL('../.githooks/post-commit',import.meta.url));
    assert.ok(!hookBytes.includes(13),'Git hooks must use LF on Windows and Linux.');
    await writeFile(hook,hookBytes);await chmod(hook,0o755);
    await writeFile(path.join(directory,'scripts','local-pipeline.mjs'),
        "import {appendFileSync} from 'node:fs'; appendFileSync(process.env.HOOK_LOG,JSON.stringify(process.argv.slice(2))+'\\n');");
    const env={...process.env,HOOK_LOG:log};
    for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'])delete env[key];
    const git=(...args)=>{
        const result=spawnSync('git',['-c','commit.gpgsign=false',...args],{cwd:directory,env,encoding:'utf8',timeout:10000,windowsHide:true});
        assert.equal(result.status,0,result.stderr||String(result.error));
    };
    git('init','-b','main');git('config','user.name','Local CI test');git('config','user.email','ci@example.invalid');
    git('config','core.hooksPath','.githooks');git('config','jokito.deployBranch','deploy-local');
    git('commit','--allow-empty','-m','main does not deploy');
    await assert.rejects(()=>readFile(log),error=>error.code==='ENOENT');
    git('switch','-c','deploy-local');git('commit','--allow-empty','-m','deploy branch executes pipeline');
    assert.deepEqual(JSON.parse((await readFile(log,'utf8')).trim()),['deploy','--from-hook']);
    git('switch','main');git('commit','--allow-empty','-m','main remains independent');
    assert.equal((await readFile(log,'utf8')).trim().split('\n').length,1);
});
