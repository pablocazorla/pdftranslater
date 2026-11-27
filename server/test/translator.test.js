import { describe, expect, it } from 'vitest';
import { buildPrompt, longId, parseLenient, salvageObject, shortId } from '../src/services/exchange.js';
import { checkGlossary, normalizeGlossary } from '../src/services/translator/glossary.js';
import { validateTranslation } from '../src/services/translator/validate.js';

const glossary = normalizeGlossary({
  id: 't',
  keep: ['Barony'],
  entries: [
    { term: 'Knight', target: 'Caballero', termPlural: 'Knights', forbid: ['Jinete'] },
    { term: 'Village', target: 'Aldea' },
    { term: 'Move', target: 'Mover', caseSensitive: true },
  ],
});
const unit = (source, extra = {}) => ({ id: 'p1-u01', kind: 'paragraph', source_text: source, plain_text: source.replace(/<[^>]+>|⟦a\d+⟧/g, ''), max_chars: 200, ...extra });

describe('validateTranslation', () => {
  it('acepta una traducción correcta', () => {
    const r = validateTranslation(unit('<b>1.</b> Place 2 knights ⟦a1⟧ here.'), '<b>1.</b> Coloca 2 caballeros ⟦a1⟧ aquí.', glossary);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it('detecta marcadores perdidos o duplicados', () => {
    expect(validateTranslation(unit('Board ⟦a1⟧.'), 'Tablero.', glossary).errors[0]).toMatch(/marcadores/);
    expect(validateTranslation(unit('Board ⟦a1⟧.'), 'Tablero ⟦a1⟧ ⟦a1⟧.', glossary).errors[0]).toMatch(/marcadores/);
  });
  it('detecta números y etiquetas', () => {
    const r = validateTranslation(unit('Take <b>15</b> points'), 'Toma <b>quince puntos', glossary);
    expect(r.errors.join()).toMatch(/números/);
    expect(r.errors.join()).toMatch(/desbalanceadas/);
  });
  it('avisa de glosario incumplido y formas prohibidas', () => {
    const r = validateTranslation(unit('Each knight moves'), 'Cada jinete se mueve', glossary);
    expect(r.warnings.join()).toMatch(/Caballero/);
    expect(r.warnings.join()).toMatch(/Jinete/);
  });
});

describe('glosario', () => {
  it('tolera flexión de género y número', () => {
    expect(checkGlossary(glossary, 'two knights', 'dos caballeros')).toEqual([]);
    expect(checkGlossary(glossary, 'the villages', 'las aldeas')).toEqual([]);
  });
  it('no confunde el verbo común con el nombre de la acción (mayúsculas)', () => {
    expect(checkGlossary(glossary, 'the knight moves', 'el caballero avanza').filter((x) => x.includes('Mover'))).toEqual([]);
    expect(checkGlossary(glossary, 'Take Action Move', 'Realiza la acción Desplazar').length).toBe(1);
  });
});

describe('prompt', () => {
  it('fija español latinoamericano, «tú» y el glosario recibido', () => {
    const p = buildPrompt({ glossary, title: 'x.pdf', part: 2, parts: 3, count: 10 });
    expect(p).toMatch(/español latinoamericano \(es-419\)/);
    expect(p).toMatch(/de "tú"/);
    expect(p).toMatch(/Knight \/ Knights → Caballero/);
    expect(p).toMatch(/NO TRADUZCAS.*Barony/);
    expect(p).toMatch(/parte 2 de 3/);
    expect(p).toMatch(/JSON A TRADUCIR:$/);
  });
});

describe('ids cortos', () => {
  it('convierten en ambos sentidos', () => {
    expect(shortId('p4-u02')).toBe('4.2');
    expect(longId('4.2')).toBe('p4-u02');
    expect(longId('12.105')).toBe('p12-u105');
    expect(longId('p3-u07')).toBe('p3-u07');
  });
});

describe('lectura de la respuesta', () => {
  it('acepta bloques de código y texto alrededor', () => {
    const r = parseLenient('Aquí va:\n```json\n{"2.6":"Objetivo del juego","2.7":"Hola"}\n```\n¡Listo!');
    expect(r.format).toBe('map');
    expect(r.truncated).toBe(false);
    expect(r.pairs).toEqual([['2.6', 'Objetivo del juego'], ['2.7', 'Hola']]);
  });
  it('rescata las traducciones completas de una respuesta cortada', () => {
    const r = parseLenient('```json\n{"1.1":"Reglamento","2.1":"Dice \\"hola\\"","2.2":"Corta');
    expect(r.truncated).toBe(true);
    expect(r.pairs).toEqual([['1.1', 'Reglamento'], ['2.1', 'Dice "hola"']]);
    expect(salvageObject('{"a":"b"}').complete).toBe(true);
  });
  it('acepta el formato anterior', () => {
    const r = parseLenient('{"texts":[{"id":"p2-u06","english_text":"x","spanish_text":"y"}]}');
    expect(r.format).toBe('legacy');
    expect(r.pairs).toEqual([['p2-u06', 'y']]);
  });
  it('explica el error si no hay nada legible', () => {
    expect(() => parseLenient('hola')).toThrow(/No se pudo leer/);
    expect(() => parseLenient('')).toThrow(/Pega primero/);
  });
});
