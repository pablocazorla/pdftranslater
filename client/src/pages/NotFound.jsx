import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-5 py-20">
      <h1 className="font-cond text-4xl font-semibold">Esta página no existe</h1>
      <p className="mt-2 text-ink-soft">El enlace puede estar mal escrito o el trabajo se borró.</p>
      <Link to="/" className="mt-6 inline-block font-medium text-proof underline underline-offset-4">
        Volver al inicio
      </Link>
    </div>
  );
}
