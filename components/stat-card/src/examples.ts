import { statCard } from "./stat-card";
import "theme/page";

export const examples = {
	"Goes to what it counts": () => statCard({ "label": "Users", "value": "1,204", "href": "#users" }),
	"Nowhere to go": () => statCard({ "label": "Delivered", "value": "98%" }),
	"Not known yet": () => statCard({ "label": "Live sign-ins" })
};
