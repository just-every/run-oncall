import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {agentRuntime} from './agent-door-runtime.mjs';
import {setup} from './oncall-agent-checklist.mjs';

export async function checklistBrowser() {
  const runtime = await agentRuntime();
  let browser;
  try {
    const {command, current, record, json} = await setup(runtime);
    const update = i => runtime.tool('oncall.incidents.update',{incident:i.id,revision:i.revision,
      change:'template-check',item:'impact',done:true,idempotency_key:randomUUID()});
    assert.equal((await runtime.adopt()).status,200);
    assert.equal((await update(record)).result._meta['com.runeditrun/error'].code,'native_authority_required');
    browser = await chromium.launch({headless:true,executablePath:process.env.ONCALL_CHROMIUM_PATH??process.env.CHROMIUM_EXECUTABLE_PATH,
      args:['--no-sandbox','--disable-gpu','--password-store=basic']});
    const context = await browser.newContext({baseURL:runtime.origin,viewport:{width:1440,height:1000}});
    await context.addCookies(runtime.cookie.split('; ').map(pair=>{
      const at=pair.indexOf('=');
      return {name:pair.slice(0,at),value:pair.slice(at+1),url:runtime.origin,httpOnly:true,sameSite:'Lax'};
    }));
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.name));
    const runbook = page.getByRole('region',{name:'Runbook',exact:true});
    const button = name => page.getByRole('button',{name,exact:true});
    const save = async name => {
      const [response] = await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/command'&&r.request().method()==='POST'),button(name).click()]);
      assert.equal(response.status(),200);
      return response.json();
    };
    const checkLayout = async () => {
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const result = await new AxeBuilder({page}).include('.checklist-access').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
      assert.deepEqual(result.violations.map(row=>row.id),[]);
    };
    await page.goto('/incidents/'+record.id);
    await runbook.getByText('Delegate checklist updates',{exact:true}).click();
    const scope = runbook.getByLabel('Applies to');
    assert.equal(await scope.inputValue(),'incident');
    await scope.selectOption({label:'Continue when I lead Inventory worker'});
    await runbook.getByLabel('Agent ID').fill(runtime.context.agentId);
    await checkLayout();
    const decision = await save('Delegate updates');
    await runbook.getByText(/Checklist delegate .*Continuing/).waitFor();
    const first = await current();
    assert.equal(first.checklistDelegation,decision.id);
    assert.equal((await update(first)).result.isError,false);
    const another = await command({type:'declare',service:record.service,title:'Another checklist',severity:'info',summary:'Synthetic'});
    const second = await command({type:'transition',incident:another.id,revision:another.revision,state:'acknowledged',summary:'Leading'});
    assert.equal(second.checklistDelegation,decision.id);
    assert.equal((await update(second)).result.isError,false);
    await page.setViewportSize({width:390,height:950});
    await page.goto('/incidents/'+second.id);
    await runbook.getByText(/Last changed by Responder assistant for Alex Chen/).waitFor();
    await runbook.getByText(/Checklist delegate .*Continuing/).waitFor();
    await checkLayout();
    const local = await save('Withdraw for this incident');
    assert.equal(local.checklistDelegation,undefined);
    assert.equal((await update(local)).result._meta['com.runeditrun/error'].code,'native_authority_required');
    assert.equal((await current()).checklistDelegation,decision.id);
    await page.goto('/settings/services/'+record.service);
    await page.getByText('Continuing checklist delegation',{exact:true}).click();
    await button('Withdraw continuing delegation').waitFor();
    await checkLayout();
    await save('Withdraw continuing delegation');
    await button('Withdraw continuing delegation').waitFor({state:'hidden'});
    const inactive = await current();
    assert.equal(inactive.checklistDelegation,undefined);
    assert.equal((await update(inactive)).result._meta['com.runeditrun/error'].code,'native_authority_required');
    assert.equal((await json('/api/state')).incidents.find(i=>i.id===second.id).template.checklist[0].done,true);
    await page.getByText('Incident template',{exact:true}).click();
    await page.getByText('Delegate template publication',{exact:true}).click();
    await page.getByLabel('Publisher agent ID').fill(runtime.context.agentId);
    await checkLayout();
    const publisher = await save('Authorize publisher');
    await button('Withdraw template access').waitFor();
    const {baseVersion,delegation,template} = (await runtime.tool('oncall.templates.read',{service:record.service})).result.structuredContent;
    assert.equal(delegation,publisher.id);
    const publish = version => runtime.tool('oncall.templates.publish',{service:record.service,baseVersion:version,delegation,
      severityWording:template.severityWording,impactPrompt:template.impactPrompt,incidentTypes:[],
      checklist:[{id:'regions',text:'Review synthetic regions'}],reason:'Revise future declarations',idempotency_key:randomUUID()});
    const revised = (await publish(baseVersion)).result.structuredContent;
    assert.equal(revised.baseVersion,2);
    await page.reload();
    await page.getByText('Incident template',{exact:true}).click();
    await page.getByText('Template history (2)',{exact:true}).click();
    await page.getByText(/Revise future declarations .* for Alex Chen/).waitFor();
    await checkLayout();
    await save('Withdraw template access');
    await button('Withdraw template access').waitFor({state:'hidden'});
    assert.equal((await publish(2)).result._meta['com.runeditrun/error'].code,'native_authority_required');
    assert.deepEqual((await current()).template,inactive.template);
    const grouping = async () => (await runtime.tool('oncall.incidents.grouping',
      {service:record.service,incident:record.id})).result.structuredContent;
    assert.equal((await grouping()).delegation,null);
    await page.getByText('Alert grouping delegation',{exact:true}).click();
    await page.getByText('Delegate alert grouping',{exact:true}).click();
    await page.getByLabel('Grouping agent ID').fill(runtime.context.agentId);
    const whole = page.getByRole('checkbox',{name:/Allow whole incident merges/});
    assert.equal(await whole.isChecked(),false);
    await whole.check();
    await checkLayout();
    const grant = await save('Authorize grouping');
    await button('Withdraw grouping access').waitFor();
    assert.equal(grant.wholeMerge,true);
    assert.equal((await grouping()).delegation,grant.id);
    assert.equal((await grouping()).whole.count,record.alerts.length);
    await page.setViewportSize({width:1440,height:1000});
    await page.reload();
    await page.getByText('Alert grouping delegation',{exact:true}).click();
    await page.getByText(/Whole incident merges allowed/).waitFor();
    await checkLayout();
    await save('Withdraw grouping access');
    await button('Withdraw grouping access').waitFor({state:'hidden'});
    assert.equal((await grouping()).delegation,null);
    assert.equal((await grouping()).whole,null);
    assert.deepEqual(errors,[]);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS native scope selection, two MCP edits, sponsor readback, incident exception, separate template publication, grouping delegation and service withdrawal at 1440 and 390');
  } finally {
    await browser?.close();
    await runtime.close();
  }
}

if (import.meta.main) await checklistBrowser();
