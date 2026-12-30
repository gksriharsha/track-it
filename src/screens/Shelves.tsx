import { HomeScreen } from "../components/AtHome";

/** What is at home, opened on the pantry. */
export default function Shelves(p: {
  onBack?: () => void;
  /** A jar opens on its figures. */
  onOpenJar: (containerId: string) => void;
  onOpenPot: (cookId: string) => void;
}) {
  return <HomeScreen start="pantry" {...p} />;
}
