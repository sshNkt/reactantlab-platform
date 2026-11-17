import { mockRetro } from "@/lib/mock"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"

export default function RetroPage() {
  return <RetroScreen data={mockRetro} />
}
