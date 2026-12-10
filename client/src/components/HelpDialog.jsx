import { useEffect, useRef, useState } from 'react';
import { CircleHelp, X } from 'lucide-react';

/* Ayuda completa de la aplicación, en un diálogo que ocupa casi toda la ventana. */

const K = ({ children }) => (
  <kbd className="rounded-[3px] border border-rule bg-sheet px-1.5 py-px font-sans text-[13px] whitespace-nowrap text-ink shadow-[0_1px_0_var(--color-rule)]">{children}</kbd>
);
const B = ({ children }) => <strong className="font-semibold text-ink">{children}</strong>;
const Note = ({ children }) => <p className="border-l-2 border-tight bg-[#fbefd2]/60 px-3 py-2 text-[15px]">{children}</p>;

function Steps({ items }) {
  return (
    <ol className="space-y-2.5">
      {items.map((t, i) => (
        <li key={i} className="flex gap-3">
          <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-ink font-cond text-[13px] font-semibold">{i + 1}</span>
          <span className="min-w-0">{t}</span>
        </li>
      ))}
    </ol>
  );
}

function List({ items }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 marker:text-ink-soft">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  );
}

function Table({ head, rows }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[15px]">
        <thead>
          <tr className="border-b border-ink/40 text-left">
            {head.map((h) => (
              <th key={h} className="py-2 pr-4 font-cond text-base font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-rule align-top">
              {r.map((c, j) => (
                <td key={j} className={`py-2 pr-4 ${j === 0 ? 'whitespace-nowrap' : ''}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const H3 = ({ children }) => <h3 className="pt-2 font-cond text-xl font-semibold">{children}</h3>;

const SECTIONS = [
  {
    id: 'que-es',
    title: 'Qué hace la aplicación',
    body: (
      <>
        <p>
          PDF Translater traduce reglamentos de juegos de mesa del inglés al <B>español latinoamericano</B> y devuelve un PDF con la <B>misma maquetación que el original</B>: cada texto traducido se
          escribe en la caja que ocupaba el texto en inglés, y las ilustraciones, colores, íconos, tablas y diagramas quedan intactos.
        </p>
        <p>
          La traducción la hace la IA que tú elijas (Claude, ChatGPT, Gemini u otra) copiando y pegando un mensaje: la aplicación prepara los textos con instrucciones y un glosario de juegos de mesa,
          y luego toma la respuesta y la maqueta. Todo el resto —leer el PDF, reconocer texto, maquetar, verificar— ocurre <B>en tu navegador</B>.
        </p>
        <p>El trabajo sigue tres etapas, que se ven arriba en cada trabajo:</p>
        <Steps
          items={[
            <>
              <B>Analizar</B>: se leen todos los textos del PDF (con OCR si hace falta) y se decide qué se traduce.
            </>,
            <>
              <B>Maquetar</B>: cada traducción se escribe en su caja, ajustando el tamaño de letra para que quepa.
            </>,
            <>
              <B>Verificar</B>: se compara el resultado con el original para detectar problemas.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'antes',
    title: 'Antes de empezar',
    body: (
      <List
        items={[
          <>
            Usa un navegador actual de escritorio (Chrome, Edge, Firefox o Safari recientes). La aplicación funciona sin servidor: <B>el PDF nunca sale de tu equipo</B>.
          </>,
          <>
            La primera vez se descarga el motor PDF (unos 22 MB) y queda guardado por el navegador. Mientras se prepara, la página de inicio lo indica; cuando dice «Motor PDF listo», ya puedes
            empezar.
          </>,
          <>
            El reconocimiento de texto (OCR) y sus herramientas se descargan solo cuando un PDF las necesita (ver{' '}
            <a href="#help-ocr" className="text-proof underline underline-offset-2">
              Cuándo se usa OCR
            </a>
            ).
          </>,
          <>Los PDF pueden pesar hasta 150 MB. Los PDF cifrados (con contraseña) no se pueden procesar.</>,
          <>
            Tus trabajos se guardan en el almacenamiento del navegador. Aparecen en <B>Trabajos recientes</B>, en la página de inicio, y se pueden borrar desde ahí. Si borras los datos del sitio en el
            navegador, se pierden.
          </>,
        ]}
      />
    ),
  },
  {
    id: 'paso1',
    title: '1. Analizar el PDF',
    body: (
      <>
        <Steps
          items={[
            <>En la página de inicio, arrastra el PDF al recuadro o haz clic en él para elegirlo.</>,
            <>
              Pulsa <B>Analizar PDF</B>. Se abre la página del trabajo y se ve el avance de la etapa «Analizar».
            </>,
            <>Al terminar, el visor muestra las páginas y el panel derecho queda listo para traducir.</>,
          ]}
        />
        <H3>Qué pasa durante el análisis</H3>
        <List
          items={[
            <>Se leen todos los textos con su fuente, tamaño, color, alineación y posición.</>,
            <>Las líneas se unen en párrafos: cada párrafo es una «caja» de texto que se traduce entera, para que la IA tenga contexto y la traducción fluya.</>,
            <>
              Se detectan los <B>íconos en línea</B> (por ejemplo, un símbolo de moneda dentro de una frase). En el texto aparecen como marcas del tipo <code>⟦a1⟧</code> y se vuelven a colocar en su
              lugar dentro de la frase traducida.
            </>,
            <>
              Se decide qué <B>no</B> se traduce: números, símbolos, direcciones web y textos decorativos muy pequeños. Estos aparecen en el panel como «textos que se mantienen», y cualquiera se puede
              traducir igual.
            </>,
            <>Se mide el espacio libre alrededor de cada caja, para que una traducción más larga pueda crecer sin tapar nada.</>,
            <>Si alguna página no tiene texto real, se usa OCR (ver la sección siguiente).</>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'ocr',
    title: 'Cuándo se usa OCR y cuándo no',
    body: (
      <>
        <p>
          El OCR (reconocimiento óptico de caracteres) lee texto a partir de su forma, como lo haría una persona mirando la página. Es más lento y menos exacto que leer el texto real del PDF, así que{' '}
          <B>solo se usa cuando no hay otra opción</B>. La aplicación lo decide sola, página por página:
        </p>
        <Table
          head={['Tipo de página', '¿OCR?', 'Cómo se borra el inglés']}
          rows={[
            [<B key="a">Texto real</B>, 'No', 'Es lo normal: el texto se lee directamente del PDF y se quita sin tocar el dibujo. Es el caso más exacto.'],
            [
              <B key="b">Letras convertidas en trazos</B>,
              'Sí',
              'Algunos PDF guardan cada letra como un dibujo vectorial («contornos»). El OCR lee el texto y luego se quitan solo los trazos de esas letras.',
            ],
            [
              <B key="c">Página que es una imagen</B>,
              'Sí',
              'Escaneos o PDF «aplanados». Se detectan los píxeles de cada letra y se pintan con el color del fondo; si el fondo tiene dibujo, se rellenan con «inpainting». La imagen corregida reemplaza a la original.',
            ],
            [<B key="d">Texto dentro de imágenes pequeñas</B>, 'No', 'Por ejemplo, el nombre impreso en la foto de una carta, en una página que tiene texto real. Queda en inglés.'],
          ]}
        />
        <H3>Detalles del OCR en páginas que son una imagen</H3>
        <List
          items={[
            <>
              Cada página se lee <B>dos veces</B>: con la imagen normal (texto oscuro sobre fondo claro) y con la imagen invertida (texto claro sobre bandas o cajas oscuras). De cada zona se queda con
              la lectura más clara.
            </>,
            <>Antes de leer, el contraste se ajusta por zonas, para que el texto oscuro sobre cajas de color medio (marrón, naranja) también se lea.</>,
            <>Del dibujo se obtienen el color del texto, su tamaño, la línea base y la negrita. Una traducción más larga solo crece hacia zonas de fondo liso, para no tapar ilustraciones.</>,
            <>
              Estas páginas necesitan dos herramientas extra, <B>numpy</B> (unos 12 MB) y, si hay texto sobre fondos con dibujo, <B>OpenCV</B> (unos 12 MB). Se descargan solo cuando hacen falta, una
              vez por sesión.
            </>,
            <>
              Los rótulos en mayúsculas sobre un fondo con dibujo (con contorno o sombra) se dejan como están, porque su contorno no se borra bien. Aparecen como «rótulo del dibujo» y se pueden
              traducir igual.
            </>,
          ]}
        />
        <H3>Qué revisar después del OCR</H3>
        <List
          items={[
            <>
              Si el OCR pudo haberse saltado una palabra, el panel del texto lo avisa: compáralo con la página original y completa la traducción. Las letras que no leyó pueden quedar visibles en la
              imagen.
            </>,
            <>
              A veces el OCR toma parte de un dibujo por texto. Elimina ese texto y, si el dibujo quedó borrado, recupéralo con un{' '}
              <a href="#help-rectangulos" className="text-proof underline underline-offset-2">
                rectángulo de «Imagen original»
              </a>
              .
            </>,
            <>Junto a cada texto leído con OCR se muestra la confianza de la lectura: cuanto más baja, más conviene revisarlo.</>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'paso2',
    title: '2. Traducir con tu IA',
    body: (
      <>
        <p>
          La traducción se hace en la pestaña <B>JSON</B> del panel derecho, en dos pasos.
        </p>
        <H3>Copiar los textos</H3>
        <Steps
          items={[
            <>
              Elige en cuántas <B>Partes</B> dividir los textos. En «Automático», cada parte se calcula para que la respuesta de la IA quepa holgada en una sola respuesta.
            </>,
            <>
              Pulsa <B>Copiar instrucciones + JSON</B> de la parte 1. El mensaje incluye las reglas de traducción (español latinoamericano, siempre «tú», mantener las marcas de íconos y el formato),
              los términos del glosario que aparecen en el PDF y los textos en un JSON compacto: <code>{'{"4.1": "texto en inglés", …}'}</code>, donde «4.1» significa página 4, texto 1.
            </>,
            <>Pégalo en un chat nuevo de tu IA y envíalo.</>,
          ]}
        />
        <p>
          También están <B>Solo JSON</B> y <B>Solo instrucciones</B>, por si prefieres armar el mensaje a tu manera, y la opción de descargar el JSON completo como archivo. Con{' '}
          <B>Solo los pendientes</B> se exportan únicamente los textos que todavía no tienen traducción.
        </p>
        <H3>Pegar la respuesta</H3>
        <Steps
          items={[
            <>Copia la respuesta completa de la IA, aunque traiga texto o un bloque de código alrededor.</>,
            <>
              Pégala en el recuadro de abajo y pulsa <B>Aplicar traducciones y maquetar</B>. Se informa cuántas traducciones se aplicaron y el PDF se maqueta de nuevo.
            </>,
            <>Si dividiste en partes, repite con cada parte.</>,
          ]}
        />
        <Note>
          Si la respuesta llega cortada, pégala igual: se aprovechan todas las traducciones completas. Después marca «Solo los pendientes», copia de nuevo y pídele a la IA solo lo que falta.
        </Note>
      </>
    ),
  },
  {
    id: 'paso3',
    title: '3. Maquetado y verificación',
    body: (
      <>
        <p>
          Después de aplicar traducciones o de editar un texto, la página se <B>vuelve a maquetar sola</B>. Al maquetar, cada traducción se ajusta a su caja: primero se usa el espacio libre alrededor
          y, si aun así no cabe, se reduce la letra.
        </p>
        <Table
          head={['Estado', 'Significado']}
          rows={[
            [<B key="ok">Cabe</B>, 'El texto entra con su tamaño original o casi.'],
            [<B key="t">Ajustado</B>, 'Entra, pero con la letra algo reducida.'],
            [<B key="s">Reducido al mínimo</B>, 'Se llegó al tamaño mínimo de letra. Conviene acortar la traducción o agrandar la caja.'],
            [<B key="o">Desborda</B>, 'No entra ni con la letra mínima. Hay que acortarlo o cambiar el tamaño de la caja.'],
          ]}
        />
        <p>
          Al final de cada maquetado se ejecuta la <B>verificación</B>, cuyo resultado está en la pestaña <B>Informe</B>: textos sin traducir, posible inglés que quedó, textos reducidos o desbordados,
          cambios inesperados en el dibujo e íconos que no se pudieron reubicar. Cada problema tiene un enlace a su página.
        </p>
        <H3>Botones de la barra superior</H3>
        <List
          items={[
            <>
              <B>Aplicar cambios</B>: aparece si hay cambios sin maquetar; vuelve a generar el PDF.
            </>,
            <>
              <B>Cancelar</B>: detiene el proceso en curso. <B>Reintentar</B> lo retoma si se canceló o falló.
            </>,
            <>
              <B>Descargar PDF</B>: guarda el PDF traducido. El nombre lleva el sufijo del idioma.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'visor',
    title: 'El visor de páginas',
    body: (
      <List
        items={[
          <>
            <B>Modos de vista</B>: «Lado a lado» (original y traducido juntos), «Comparar» (una cortina deslizante sobre la misma página) y «Traducido».
          </>,
          <>
            <B>Navegar</B>: con las flechas de la barra, con <K>←</K> <K>→</K> o con las miniaturas de la columna izquierda.
          </>,
          <>
            <B>Zoom</B>: botones + y −, <K>Ctrl</K> + rueda del ratón (o pellizco en el trackpad) hacia el puntero, y «Ajustar al ancho». Con zoom, arrastra el fondo para desplazarte.
          </>,
          <>
            <B>Ocultar cajas</B> / <B>Mostrar cajas</B>: muestra u oculta los recuadros de los textos sobre la página. Hacer clic en un recuadro selecciona ese texto.
          </>,
          <>
            <B>Rectángulo</B>: dibuja rectángulos de fondo (ver{' '}
            <a href="#help-rectangulos" className="text-proof underline underline-offset-2">
              Rectángulos de fondo
            </a>
            ).
          </>,
        ]}
      />
    ),
  },
  {
    id: 'textos',
    title: 'Editar un texto',
    body: (
      <>
        <p>
          La pestaña <B>Textos</B> lista los textos de la página actual, con el avance total arriba («X de Y textos traducidos»). Un círculo vacío indica un texto pendiente; el color del punto, cómo
          quedó maquetado. Con <B>Solo pendientes</B> se ocultan los ya traducidos.
        </p>
        <p>Haz clic en un texto de la lista, o en su caja sobre la página, para abrir su editor:</p>
        <H3>Traducción</H3>
        <List
          items={[
            <>Arriba se ve el original en inglés. Si se leyó con OCR, también la confianza de la lectura.</>,
            <>
              Escribe o corrige la traducción. Los botones <B>N</B> y <B>C</B> ponen en negrita o cursiva la selección, y los íconos del original se insertan donde está el cursor.
            </>,
            <>Mientras escribes, se mide en vivo cómo cabría el texto en su caja.</>,
            <>
              <B>Guardar</B>, o <B>Guardar y siguiente</B> (<K>Ctrl</K> + <K>Enter</K>) para pasar al próximo texto pendiente. <B>Deshacer</B> vuelve a la traducción anterior.
            </>,
          ]}
        />
        <H3>Tamaño y caja</H3>
        <List
          items={[
            <>
              <B>Tamaño (pt)</B>: fija el tamaño de letra. Vacío significa automático.
            </>,
            <>
              <B>Ancho (pt)</B>: también se cambia arrastrando el tirador del costado de la caja seleccionada. Se mantiene la alineación: una caja alineada a la derecha crece hacia la izquierda, y una
              centrada, hacia los dos lados.
            </>,
            <>
              <B>Alto (pt)</B>: también con el tirador del borde inferior. La caja queda anclada arriba; con alto fijo ya no crece hacia abajo y, si el texto no cabe, se reduce la letra. Si le das
              alto para varias líneas a un rótulo de una sola, se parte en líneas en vez de achicarse.
            </>,
            <>Con un tirador enfocado, las flechas cambian la medida de a 1 pt, o de a 10 pt con Mayús.</>,
          ]}
        />
        <H3>Estilo</H3>
        <List
          items={[
            <>
              <B>Color</B> del texto.
            </>,
            <>
              <B>Fuente</B>: elige otra fuente sustituta con vista previa del texto real en cada opción, y cómo cabría en su caja.
            </>,
          ]}
        />
        <H3>Posición</H3>
        <List
          items={[
            <>
              Arrastra la caja seleccionada sobre la página traducida, o muévela con los botones de flecha del panel (de a 1 pt) o con las flechas del teclado (1 pt; 10 pt con Mayús; 0,5 pt con Alt).
            </>,
            <>
              <B>Restablecer</B> la devuelve a su posición original.
            </>,
          ]}
        />
        <H3>Otras acciones</H3>
        <List
          items={[
            <>
              <B>Dejar en inglés</B>: el texto queda como en el original. <B>Traducir este texto</B> hace lo contrario con un texto que se mantenía.
            </>,
            <>
              <B>Eliminar texto</B>: el texto desaparece del PDF traducido (útil para restos que el OCR leyó mal). <B>Restaurar texto</B> lo recupera.
            </>,
            <>
              <B>Duplicar</B>: crea una copia del texto, con su traducción y ajustes, algo desplazada y ya seleccionada para moverla. Con <B>Página de la copia</B> y <B>Llevar a esa página</B> se pasa
              a otra página. El original no cambia; <B>Eliminar copia</B> la quita. Las copias no entran en el JSON para la IA ni en el conteo de avance. Los textos curvos no se pueden duplicar.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'rectangulos',
    title: 'Rectángulos de fondo',
    body: (
      <>
        <p>
          Sirven para tapar algo detrás de un texto o para recuperar una parte del dibujo. <B>Siempre quedan detrás de los textos.</B>
        </p>
        <Steps
          items={[
            <>
              Pulsa <B>Rectángulo</B> en la barra del visor (en «Lado a lado» o «Traducido»).
            </>,
            <>
              En la barra que aparece debajo, elige el relleno: <B>Color</B> o <B>Imagen original</B>.
            </>,
            <>Dibújalo arrastrando el puntero en la página traducida. Al soltar, se abre su panel para seguir editándolo.</>,
          ]}
        />
        <Table
          head={['Relleno', 'Para qué sirve']}
          rows={[
            [
              <B key="c">Color</B>,
              'Tapa lo que hay debajo con un color. Se propone el color del fondo que lo rodea; se cambia con el selector o con el cuentagotas. Si tapa un texto que se deja en inglés, ese texto se vuelve a escribir encima.',
            ],
            [
              <B key="o">Imagen original</B>,
              'Deja ver la página original en esa zona. Sirve para recuperar un dibujo que el OCR tomó por texto: elimina el texto que sobra y dibuja el rectángulo sobre el dibujo. Muestra el original tal cual, inglés incluido, así que conviene ajustarlo solo al dibujo.',
            ],
          ]}
        />
        <List
          items={[
            <>Se mueve arrastrándolo o con las flechas (1 pt, o 10 pt con Mayús), y se redimensiona con sus 8 tiradores o escribiendo X, Y, ancho y alto.</>,
            <>
              Se elimina desde su panel o con <K>Supr</K>.
            </>,
            <>Los rectángulos de la página aparecen arriba de la pestaña Textos para volver a abrirlos.</>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'glosario',
    title: 'Glosario',
    body: (
      <List
        items={[
          <>
            La pestaña <B>Glosario</B> tiene los términos de juegos de mesa con su traducción fija (por ejemplo, «Token», «Deck», «Victory points»). Es único para todos tus trabajos.
          </>,
          <>
            Cada término tiene la traducción que debe usarse y, opcionalmente, <B>formas prohibidas</B> que la IA no debe usar.
          </>,
          <>Solo se envían a la IA los términos que aparecen en el PDF, para no alargar el mensaje.</>,
          <>
            Busca, agrega o quita términos y pulsa <B>Guardar</B>. Los cambios se aplican a las próximas instrucciones que copies.
          </>,
        ]}
      />
    ),
  },
  {
    id: 'fuentes',
    title: 'Fuentes',
    body: (
      <>
        <p>
          Las fuentes de un PDF suelen venir incrustadas solo con las letras que usa el texto en inglés (sin ñ ni tildes), así que no sirven para el español. Cada fuente original se reemplaza por una{' '}
          <B>fuente libre del mismo estilo</B> (por ejemplo, Barlow, EB Garamond o Grenze Gotisch).
        </p>
        <List
          items={[
            <>
              En la pestaña <B>Fuentes</B> ves las fuentes del PDF y qué estilo («rol») se asignó a cada una: texto, títulos, decorativa, etc.
            </>,
            <>
              Las <B>reglas de asignación</B> se aplican en orden según el nombre de la fuente original (admiten expresiones regulares). Lo que no coincide usa el estilo por defecto.
            </>,
            <>Cada estilo indica qué archivos de fuente usar para normal, negrita y cursiva.</>,
            <>Para cambiar la fuente de un solo texto, usa el selector de fuente de su editor.</>,
            <>
              Para usar fuentes propias con licencia, colócalas en <code>fonts/custom/</code> del proyecto, vuelve a construir la aplicación y asígnalas aquí.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    id: 'atajos',
    title: 'Atajos de teclado',
    body: (
      <Table
        head={['Tecla', 'Acción']}
        rows={[
          [
            <>
              <K>←</K> <K>→</K>
            </>,
            'Página anterior / siguiente (si no estás escribiendo ni tienes enfocada una caja o un tirador)',
          ],
          [
            <>
              <K>+</K> <K>−</K> <K>0</K>
            </>,
            'Acercar, alejar y volver al 100 %',
          ],
          [
            <>
              <K>Ctrl</K> + rueda
            </>,
            'Zoom hacia el puntero',
          ],
          [
            <>
              <K>Ctrl</K> + <K>Enter</K>
            </>,
            'Guardar la traducción y pasar al siguiente pendiente',
          ],
          ['Flechas (con una caja de texto enfocada)', 'Mover de a 1 pt; con Mayús, de a 10 pt; con Alt, de a 0,5 pt'],
          ['Flechas (con un rectángulo enfocado)', 'Mover de a 1 pt; con Mayús, de a 10 pt'],
          ['Flechas (con un tirador enfocado)', 'Cambiar el ancho o el alto de a 1 pt; con Mayús, de a 10 pt'],
          [<K key="s">Supr</K>, 'Eliminar el rectángulo seleccionado'],
          [<K key="e">Esc</K>, 'Quitar la selección, o salir del modo de dibujo de rectángulos'],
        ]}
      />
    ),
  },
  {
    id: 'tecnologia',
    title: 'Tecnologías usadas',
    body: (
      <>
        <Table
          head={['Parte', 'Tecnología']}
          rows={[
            ['Interfaz', 'React, Vite, Tailwind CSS y TanStack Query.'],
            [
              'Motor PDF',
              'Python ejecutado en el navegador con Pyodide (WebAssembly) y PyMuPDF (MuPDF): lectura de textos, borrado del inglés, maquetado y verificación. Corre en un Web Worker, así la interfaz no se congela.',
            ],
            ['Fuentes', 'fontTools para medir y dibujar el texto con las fuentes sustitutas.'],
            ['OCR', 'Tesseract.js (Tesseract en WebAssembly) con el modelo de inglés de mejor calidad.'],
            ['Páginas imagen', 'numpy para el análisis de píxeles y OpenCV para el relleno de fondos con dibujo («inpainting»). Se descargan solo si hacen falta.'],
            ['Almacenamiento', 'IndexedDB del navegador para los trabajos, archivos y ajustes.'],
            ['Traducción', 'La IA que elijas, mediante copiar y pegar. La aplicación no se conecta a ninguna IA ni necesita claves.'],
          ]}
        />
      </>
    ),
  },
  {
    id: 'privacidad',
    title: 'Privacidad y almacenamiento',
    body: (
      <List
        items={[
          <>El PDF y todo lo que se genera se guardan solo en tu navegador. No se sube nada a ningún servidor.</>,
          <>Lo único que sale de tu equipo es lo que tú copias y pegas en tu IA: los textos del PDF y las instrucciones.</>,
          <>La página de inicio muestra cuánto espacio usan tus trabajos. Borra los que ya no necesites desde «Trabajos recientes».</>,
        ]}
      />
    ),
  },
  {
    id: 'limites',
    title: 'Limitaciones conocidas',
    body: (
      <List
        items={[
          <>El texto dentro de imágenes pequeñas (fotos de cartas o componentes en una página con texto real) no se traduce.</>,
          <>Una frase de otro color dentro de un párrafo toma el color del párrafo. Se puede recolorear el texto entero desde su editor.</>,
          <>El OCR puede saltarse palabras o leer como texto partes de un dibujo, sobre todo con poco contraste o letras decorativas: revisa los avisos del panel.</>,
          <>Los textos curvos se traducen, pero no se pueden duplicar ni cambiar de ancho o alto.</>,
          <>Los PDF cifrados no se pueden procesar.</>,
        ]}
      />
    ),
  },
];

export default function HelpDialog() {
  const ref = useRef(null);
  const bodyRef = useRef(null);
  const [active, setActive] = useState(SECTIONS[0].id);

  const open = () => {
    ref.current?.showModal();
    bodyRef.current?.scrollTo({ top: 0 });
    setActive(SECTIONS[0].id);
  };

  // índice: marca la sección que se está leyendo
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (vis) setActive(vis.target.id.replace('help-', ''));
      },
      { root, rootMargin: '0px 0px -70% 0px' },
    );
    root.querySelectorAll('section[id^="help-"]').forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, []);

  const go = (e, id) => {
    e.preventDefault();
    bodyRef.current?.querySelector(`#help-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="inline-flex h-9 items-center gap-2 rounded-[3px] border border-ink/25 px-3 text-sm font-medium text-ink hover:border-ink hover:bg-sheet"
        aria-haspopup="dialog"
      >
        <CircleHelp className="size-4" aria-hidden />
        Cómo funciona
      </button>
      <dialog
        ref={ref}
        aria-labelledby="help-title"
        onClick={(e) => e.target === ref.current && ref.current.close()}
        className="m-auto h-[95vh] max-h-[95vh] w-[95vw] max-w-[95vw] overflow-hidden rounded-[4px] bg-sheet p-0 text-ink shadow-2xl backdrop:bg-ink/60"
      >
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-3 border-b border-rule bg-paper px-6 py-3">
            <h2 id="help-title" className="font-cond text-2xl font-semibold">
              Cómo funciona PDF Translater
            </h2>
            <button type="button" onClick={() => ref.current?.close()} className="ml-auto rounded p-1.5 text-ink-soft hover:bg-ink/5 hover:text-ink" aria-label="Cerrar la ayuda">
              <X className="size-5" />
            </button>
          </header>
          <div className="flex min-h-0 flex-1">
            <nav className="scroll-thin hidden w-64 shrink-0 overflow-y-auto border-r border-rule bg-paper/50 py-4 md:block" aria-label="Secciones de la ayuda">
              <ul>
                {SECTIONS.map((s) => (
                  <li key={s.id}>
                    <a
                      href={`#help-${s.id}`}
                      onClick={(e) => go(e, s.id)}
                      aria-current={active === s.id ? 'true' : undefined}
                      className={`block border-l-2 px-5 py-1.5 text-[15px] ${active === s.id ? 'border-proof font-medium text-ink' : 'border-transparent text-ink-soft hover:text-ink'}`}
                    >
                      {s.title}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <div
              ref={bodyRef}
              className="scroll-thin min-w-0 flex-1 overflow-y-auto px-6 py-6 md:px-10"
              onClick={(e) => {
                const a = e.target.closest('a[href^="#help-"]');
                if (a) go(e, a.getAttribute('href').slice(6));
              }}
            >
              <div className="max-w-[78ch] space-y-12 pb-[40vh] text-[16px] leading-relaxed">
                {SECTIONS.map((s) => (
                  <section key={s.id} id={`help-${s.id}`} className="scroll-mt-4 space-y-3">
                    <h2 className="border-b border-rule pb-1 font-cond text-3xl font-semibold tracking-tight">{s.title}</h2>
                    {s.body}
                  </section>
                ))}
              </div>
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
