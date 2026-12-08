// Grey placeholder shapes shown while a page loads, laid out like the page
// they stand in for so nothing jumps when the real content arrives.

function Posters({ n }: { n: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <div className="poster-card" key={i}>
          <div className="poster-frame skel" />
          <div className="skel skel-line" style={{ width: `${60 + ((i * 17) % 35)}%` }} />
        </div>
      ))}
    </>
  )
}

export function RowSkeleton({ n = 8 }: { n?: number }) {
  return (
    <section className="row">
      <div className="row-head">
        <div className="skel skel-heading" />
      </div>
      <div className="row-body">
        <div className="row-scroller skel-scroller">
          <Posters n={n} />
        </div>
      </div>
    </section>
  )
}

/** Home: the spotlight, then a few rows of posters. */
export function HomeSkeleton() {
  return (
    <div className="home skel-page" aria-busy="true" aria-label="Loading">
      <div className="skel skel-hero" />
      <div className="rows">
        <RowSkeleton />
        <RowSkeleton />
        <RowSkeleton />
      </div>
    </div>
  )
}

/** A grid of posters, for a library or collection still loading. */
export function GridSkeleton({ n = 18 }: { n?: number }) {
  return (
    <div className="poster-grid skel-page" aria-busy="true" aria-label="Loading">
      <Posters n={n} />
    </div>
  )
}

/** A page with a heading over a poster grid. */
export function GridPageSkeleton() {
  return (
    <div className="page skel-page" aria-busy="true" aria-label="Loading">
      <div className="page-head">
        <div className="skel skel-title" />
      </div>
      <GridSkeleton />
    </div>
  )
}

/** A title's details: poster beside the title, facts and overview. */
export function DetailSkeleton() {
  return (
    <div className="detail skel-page" aria-busy="true" aria-label="Loading">
      <div className="detail-content">
        <div className="detail-main">
          <div className="detail-poster skel" />
          <div className="detail-info skel-detail-info">
            <div className="skel skel-title" />
            <div className="skel skel-line" style={{ width: '40%' }} />
            <div className="skel skel-button" />
            <div className="skel skel-line" style={{ width: '90%' }} />
            <div className="skel skel-line" style={{ width: '85%' }} />
            <div className="skel skel-line" style={{ width: '60%' }} />
          </div>
        </div>
        <div className="rows">
          <RowSkeleton n={6} />
        </div>
      </div>
    </div>
  )
}

/** Any page still downloading its code. */
export function PageSkeleton() {
  return (
    <div className="page skel-page" aria-busy="true" aria-label="Loading">
      <div className="page-head">
        <div className="skel skel-title" />
      </div>
      <div className="skel skel-block" />
      <div className="skel skel-block" style={{ height: 120 }} />
    </div>
  )
}
