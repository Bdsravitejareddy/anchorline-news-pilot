import PreviewFrame from "../components/PreviewFrame";

/** Landing page: the uploaded preview design (public/landing.html), inside the app's own sidebar and layout. */
export default function Landing() {
  return <PreviewFrame src="/landing.html?embed=1" title="Anchorline pilot — landing page" minHeight={400} />;
}
