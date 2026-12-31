import { Link } from 'react-router-dom';
import Logo from './Logo';

const CURRENT_YEAR = new Date().getFullYear();

export default function AuthLayout({ title, description, children, footer }) {
  return (
    <div className="min-h-screen bg-gray-50 px-4 py-8 sm:py-12">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] w-full max-w-[420px] flex-col justify-center">
        <div className="mb-8">
          <Link to="/login" className="inline-flex" aria-label="FlowPilot home">
            <Logo size="md" />
          </Link>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white px-6 py-7 sm:px-7">
          <div className="mb-6">
            <h1 className="text-xl font-semibold tracking-tight text-gray-900">{title}</h1>
            {description ? <p className="mt-1.5 text-sm text-gray-500">{description}</p> : null}
          </div>
          {children}
        </div>

        {footer ? <div className="mt-6 text-center text-sm text-gray-500">{footer}</div> : null}

        <p className="mt-8 text-center text-xs text-gray-400">
          &copy; {CURRENT_YEAR} FlowPilot
        </p>
      </div>
    </div>
  );
}
