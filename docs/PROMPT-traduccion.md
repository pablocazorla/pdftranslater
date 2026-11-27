# Prompt para traducir con cualquier IA

La app genera este mensaje automáticamente en la pestaña **JSON** de cada trabajo. La traducción es siempre al español latinoamericano, tratando al jugador de «tú», con el glosario de juegos de mesa; del glosario solo se incluyen los términos que aparecen en los textos enviados. Abajo está la versión con el glosario completo.

## Formato (compacto)

Envío (lo que copia la app, a continuación del prompt):

```json
{"2.6":"Goal of the Game","2.7":"At the farthest reaches of the Empire, five barons fight for power.","4.2":"<b>2.</b> Place all of the resource tokens next to the game board ⟦a2⟧ ."}
```

Respuesta esperada (lo que se pega de vuelta en la app):

```json
{"2.6":"Objetivo del juego","2.7":"En los confines más remotos del Imperio, cinco barones luchan por el poder.","4.2":"<b>2.</b> Coloca todas las fichas de recurso junto al tablero ⟦a2⟧ ."}
```

- La clave indica página y texto: `4.2` = página 4, texto 2.
- La IA no repite el inglés: la respuesta ocupa aproximadamente lo mismo que el envío, menos de la mitad que con el formato anterior.
- Los textos pueden llevar `<b>`, `<i>`, `<br>` y marcadores de íconos `⟦a1⟧`, que la IA debe conservar.
- Si la respuesta llega cortada, la app aprovecha todas las traducciones completas; luego se copian «Solo los pendientes» para pedir el resto.
- La app divide automáticamente el documento en partes cuando la respuesta estimada supera unos 36 000 caracteres (~11 000 tokens).
- La importación también acepta el formato anterior `{"texts":[{"id","english_text","spanish_text"}]}`.

## Prompt

```text
Eres un traductor profesional de reglamentos de juegos de mesa. Traduce del inglés al español latinoamericano (es-419) los textos del reglamento "nombre-del-reglamento.pdf".

CÓMO RESPONDER
- Recibirás un objeto JSON cuyas claves identifican cada texto ("4.1" = página 4, texto 1) y cuyos valores son los textos en inglés.
- Devuelve un objeto JSON con LAS MISMAS CLAVES, en el mismo orden, y como valor la traducción de cada texto. No repitas el inglés.
  Ejemplo: {"2.6":"Goal of the Game","2.7":"At the farthest reaches of the Empire…"} → {"2.6":"Objetivo del juego","2.7":"En los confines del Imperio…"}
- Responde SOLO con el JSON, en una sola línea o con el formato que prefieras, sin explicaciones antes ni después. Si tu interfaz lo permite, ponlo en un único bloque de código.
- No omitas claves. Si tu respuesta va a ser demasiado larga, termina igualmente el JSON con las claves que completaste.

REGLAS DE TRADUCCIÓN
1. Traduce de forma fiel y completa. No añadas ni omitas información, aunque el original tenga erratas.
2. Dirígete al jugador de "tú" (coloca, mueve, roba…), de forma coherente en todo el documento.
3. Conserva EXACTAMENTE las etiquetas <b>…</b>, <i>…</i> y <br> (negrita, cursiva y salto de línea), colocándolas alrededor de las palabras equivalentes. No inventes otras etiquetas.
4. Los marcadores ⟦a1⟧, ⟦a2⟧… son íconos o insignias gráficas que van dentro del texto. Copia cada uno exactamente una vez, en el lugar que le corresponda en la frase traducida.
5. Conserva todos los números, símbolos (+1, ≥15, #1), referencias de página ("p.5") y las letras que identifican acciones o diagramas (A, B, C…).
6. El texto traducido debe caber en el mismo espacio que el original: prefiere formulaciones naturales y concisas, sin perder reglas. Los títulos y rótulos breves deben quedar igual de breves.
7. Mantén el estilo de un reglamento publicado: claro, imperativo y coherente. Usa la misma traducción para el mismo término en todo el documento. En títulos, mayúscula solo en la primera palabra y en los nombres propios.
8. Si un texto no debe traducirse (nombre propio, marca, dirección web), devuélvelo igual que el original.
9. Usa la puntuación del idioma destino (¿…?, ¡…!). Para citar usa comillas «…»; si usas comillas dobles, escápalas como \" para no romper el JSON.

GLOSARIO OBLIGATORIO (inglés → español latinoamericano). Usa siempre estos términos, adaptando género y número:
- Rulebook → Reglamento (nunca: Libro de reglas)
- Game board → Tablero
- Board → Tablero
- Scoreboard → Tablero de puntuación
- Scoring counter / Scoring counters → Marcador de puntuación / Marcadores de puntuación
- Victory points → Puntos de victoria
- Token / Tokens → Ficha / Fichas
- Tile / Tiles → Loseta / Losetas (nunca: Baldosa, Azulejo)
- Card / Cards → Carta / Cartas (nunca: Tarjeta)
- Deck → Mazo
- Discard → Descartar
- Player sheet / Player sheets → Hoja de jugador / Hojas de jugador
- Reference sheet / Reference sheets → Hoja de referencia / Hojas de referencia
- First player token → Ficha de jugador inicial
- Starting player → Jugador inicial
- Turn order → Orden de turno
- Round / Rounds → Ronda / Rondas
- Supply → Reserva (nunca: Suministro)
- General supply → Reserva general
- Space / Spaces → Espacio / Espacios
- Game Setup → Preparación de la partida
- Setup → Preparación
- Expansion → Expansión
- Game Contents → Componentes
- Clockwise → En el sentido de las agujas del reloj
- Anti-clockwise → En sentido contrario a las agujas del reloj
- Tie → Empate
- End of the game → Final de la partida

JSON A TRADUCIR:
```
