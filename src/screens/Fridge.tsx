import { HomeScreen } from "../components/AtHome";

/** What is at home, opened on the fridge. */
export default function Fridge(p: {
  onBack?: () => void;
  onOpenPot: (cookId: string) => void;
  /** A jar opens on its figures. */
  onOpenJar: (containerId: string) => void;
}) {
  return <HomeScreen start="fridge" {...p} />;
}
