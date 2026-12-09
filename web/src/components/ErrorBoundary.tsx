import { Component, type ReactNode } from 'react'

// After a new release the old page may ask for a chunk that no longer
// exists. Reloading once picks up the new build; the flag stops a loop.
const RELOADED = 'bb.chunkReload'

function staleChunk(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)
}

type Props = { children: ReactNode; resetKey?: string; fullScreen?: boolean }
type State = { error: unknown }

// ErrorBoundary shows a "Something went wrong" panel instead of a blank app
// when a page throws while drawing. Inside the layout the menu stays, and
// moving to another page (a new resetKey) clears it.
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: unknown): State {
    return { error }
  }

  componentDidCatch(error: unknown) {
    console.error(error)
    if (staleChunk(error) && !sessionStorage.getItem(RELOADED)) {
      sessionStorage.setItem(RELOADED, '1')
      window.location.reload()
    }
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    if (!this.state.error) {
      return this.props.children
    }
    const stale = staleChunk(this.state.error)
    return (
      <div className={`empty-hero crash${this.props.fullScreen ? ' crash-full' : ''}`} role="alert">
        <img src="/brand/mascot.png" alt="" />
        <h2>{stale ? 'BingeBandit was updated' : 'Something went wrong'}</h2>
        <p>
          {stale
            ? 'This page is from the version before. Reload to get the new one.'
            : 'This page hit a problem it couldn’t recover from. Reloading usually fixes it.'}
        </p>
        <div className="crash-actions">
          <button
            className="btn btn-primary"
            onClick={() => {
              sessionStorage.removeItem(RELOADED)
              window.location.reload()
            }}
          >
            Reload
          </button>
          {!this.props.fullScreen && (
            <button className="btn" onClick={() => window.history.back()}>
              Go back
            </button>
          )}
        </div>
        {!stale && this.state.error instanceof Error && (
          <details className="crash-details">
            <summary>Details</summary>
            <code>{this.state.error.message}</code>
          </details>
        )}
      </div>
    )
  }
}

// A successful start clears the reload flag so the next release can use it.
export function clearChunkReload() {
  window.setTimeout(() => sessionStorage.removeItem(RELOADED), 10_000)
}
