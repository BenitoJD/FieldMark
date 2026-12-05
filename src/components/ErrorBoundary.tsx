import React from 'react';

interface Props {
  children: React.ReactNode;
  fallback?: React.ReactNode;
  /** Short label for the crashed area (shown in the fallback). */
  area?: string;
}

interface State {
  hasError: boolean;
  errorMessage?: string;
}

const isStaleChunkError = (message: string): boolean =>
  /Failed to fetch dynamically imported module|Loading chunk|Importing a module script failed/i.test(message);

/**
 * Route-level error boundary. Any render error in a page keeps the app shell
 * alive (previously an uncaught error blanked the entire SPA) and offers a
 * recovery path. Stale-chunk errors (after a redeploy) reload once.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error?.message };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary] caught render error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleHome = () => {
    window.location.hash = '#/dashboard';
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      const staleChunk = isStaleChunkError(this.state.errorMessage || '');
      return (
        <div className="min-h-[60vh] flex flex-col items-center justify-center bg-white px-6 text-center" role="alert">
          <div className="w-16 h-16 rounded-full bg-rose-100 flex items-center justify-center mb-4">
            <svg className="w-8 h-8 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-800 mb-2">
            {this.props.area ? `This ${this.props.area} hit a problem` : 'Something went wrong'}
          </h2>
          <p className="text-sm text-slate-600 mb-6 max-w-md">
            {staleChunk
              ? 'A newer version of the app is available. Reload to load the latest files.'
              : 'An unexpected error occurred. Your data is safe — reload to try again, or return to the dashboard.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={this.handleReload}
              className="px-6 py-2.5 bg-primary text-white rounded-xl text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              Reload
            </button>
            <button
              onClick={this.handleHome}
              className="px-6 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-sm font-semibold hover:bg-slate-200 transition-colors"
            >
              Back to dashboard
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
