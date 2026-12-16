import test from 'node:test';
import assert from 'node:assert/strict';
import { product, validGtin, checkConflicts, parseSheet, catalogMatch, indexProducts } from '../src/catalog/model.js';

const first = product({name:'Produto A', supplier:'Loja A', gtin:'4006381333931', sig:'004636-1', sigs:'AZ-1', gtins:'96385074'});
const second = product({name:'Produto B', supplier:'Loja B', gtin:'036000291452', sig:'004636-1'});

test('GS1 validates all four lengths and preserves leading zeros', () => {
  for (const code of ['96385074','036000291452','4006381333931','10012345000017']) {
    assert.ok(validGtin(code));
    assert.ok(!validGtin(code.slice(0,-1) + '0'));
  }
  assert.ok(!validGtin('000000000'));
  assert.equal(second.gtin,'036000291452');
  const fields = {name:'Interno', supplier:'', sig:'', gtin:' 00\u200babc'};
  assert.throws(() => product(fields), /inválido/);
  assert.deepEqual(product({...fields, internal:true}).invalid,['00abc']);
});

test('Duplicates include aliases and are scoped by supplier for SIG', () => {
  checkConflicts([first],[second]);
  assert.throws(() => checkConflicts([first],[product({name:'X',supplier:' loja A ',gtin:'',sig:'az-1'})]));
  assert.throws(() => checkConflicts([first],[product({name:'X',supplier:'Y',gtin:'96385074',sig:''})]));
});

test('Only exact matches rename and manual selection resolves ambiguity', () => {
  const index = indexProducts([first,second]);
  const match = (name, id, template = '{gtin}_{sig}') => catalogMatch({name,productId:id},index,template,'image/jpeg',2);
  assert.ok(match('004636-1 .png').blocked);
  assert.equal(match('004636-1.png',second.id).outputName,'036000291452_004636-1.jpg');
  assert.equal(match('AZ-1.png',null,'{fornecedor}_{sig}_{seq}').outputName,'Loja A_004636-1_2.jpg');
  assert.equal(match('96385074.png',null,'{sig}').outputName,'004636-1.jpg');
  assert.equal(match('abc96385074.png').matched,false);
  assert.ok(match('AZ-1.png',null,'{unknown}').blocked);
});

test('UTF-8 sheet import preserves quotes, aliases and zeros, rejecting invalid rows', () => {
  const [p] = parseSheet('\uFEFFnome;sig;sigs\r\n"Kit; ""A""";001;AS|002');
  assert.equal(p.name,'Kit; "A"');
  assert.deepEqual(p.sigs,['001','AS','002']);
  assert.equal(parseSheet('nome\tsig\nKit\t0001')[0].sig,'0001');
  assert.throws(() => parseSheet('nome,sig\nA,001\nB,'), /Registro 2/);
});
