import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="page">
      <div className="page-head">
        <p className="eyebrow">Page not found</p>
        <h1 className="page-title">There is no page at this address</h1>
      </div>
      <p><Link to="/">Go to building search</Link></p>
    </div>
  );
}
