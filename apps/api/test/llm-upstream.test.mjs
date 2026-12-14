import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { LlmService } from '../dist/core/llm.js';
const llm = {baseUrl:'https://models.example.test/v1', apiKey:'fixture-private-key', model:'test-model'};
afterEach(() => mock.restoreAll());
for (const [status, expected] of [[401,'LLM_AUTH_FAILED'],[403,'LLM_AUTH_FAILED'],[402,'LLM_QUOTA_EXHAUSTED'],[429,'LLM_RATE_LIMITED'],[400,'LLM_REQUEST_REJECTED'],[404,'LLM_REQUEST_REJECTED'],[422,'LLM_REQUEST_REJECTED'],[500,'LLM_UPSTREAM']]) {
  test(`upstream ${status} has a specific safe error in streams and completions`, async () => {
    const logs=[];
    mock.method(Logger.prototype, 'warn', message => logs.push(String(message)));
    mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({error:{message:'fixture-private-key private conversation'}}),{status}));
    const service=new LlmService({llm});
    const req={raw:new EventEmitter()};
    const options={messages:[{role:'user',content:'private conversation'}]};
    const check=error => {
      assert.equal(error.getResponse().error.code,expected);
      assert.doesNotMatch(JSON.stringify(error.getResponse()),/fixture-private-key|private conversation|一时想不起来/);
      return true;
    };
    await assert.rejects(service.streamChat(req,{raw:new EventEmitter()},options),check);
    await assert.rejects(service.completion(options),check);
    assert.equal(logs.length,2);
    assert.ok(logs.every(line=>JSON.parse(line).status===status));
    assert.doesNotMatch(logs.join('\n'),/fixture-private-key|private conversation/);
  });
}
test('successful streaming still delivers content, completion and callback',async()=>{
  mock.method(globalThis,'fetch',async()=>new Response('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n',{status:200}));
  const chunks=[];let finished='',ended=false;
  const raw=Object.assign(new EventEmitter(),{writeHead(){},write(chunk){chunks.push(chunk);},end(){ended=true;this.writableEnded=true;},writableEnded:false});
  const service=new LlmService({llm});
  await service.streamChat({raw:new EventEmitter()},{raw,hijack(){}},{messages:[{role:'user',content:'你好'}],onFinish(text){finished=text;}});
  assert.equal(finished,'你好');assert.equal(ended,true);
  assert.match(chunks.join(''),/event: delta/);assert.match(chunks.join(''),/event: done/);
});

test("background decisions honor per-character model and disable DeepSeek thinking", async () => {
  let payload;
  mock.method(globalThis, "fetch", async (_url, options) => {
    payload = JSON.parse(options.body);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"skill":null}' } }] }),
      { status: 200 },
    );
  });
  const service = new LlmService({
    llm: { ...llm, baseUrl: "https://api.deepseek.com" },
  });
  await service.completion({
    model: "character-model",
    messages: [{ role: "user", content: "test" }],
  });
  assert.equal(payload.model, "character-model");
  assert.deepEqual(payload.thinking, { type: "disabled" });
});
