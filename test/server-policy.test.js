import test from 'node:test'
import assert from 'node:assert/strict'
import {previewAllowed} from '../src/preview.js'
import {serverEnv} from '../src/deploy.js'

test('preview accepts only loopback requests for this origin',()=>{
  const host='127.0.0.1:4173'
  const allowed=(headers,url='/')=>previewAllowed({headers:{host,...headers},url})
  assert.ok(allowed({}))
  assert.ok(allowed({origin:'http://'+host,'sec-fetch-site':'same-origin'},'/api/preview'))
  for(const headers of [{host:'other.test:4173'},{host:undefined},{origin:'null'},
    {origin:'https://other.test'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'}])
    assert.equal(allowed(headers),false)
  assert.equal(allowed({},'//other.test'),false)
})

test('production child has only runtime settings, no deployment secrets',()=>{
  const config={WV_DATA:'data',WV_ORIGIN:'https://example.org',WV_TLS_KEY:'path',WV_ACME_EMAIL:'a@example.org'}
  assert.deepEqual(serverEnv({...config,WV_SSH_KEY:'ssh',SSH_AUTH_SOCK:'agent',GITHUB_TOKEN:'secret',
    AWS_SECRET_ACCESS_KEY:'secret',LD_PRELOAD:'lib',WV_CONTROL:'other',WV_STAGE:'1'}),config)
})
