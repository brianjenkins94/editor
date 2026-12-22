import { badgeLine } from "./badge-line";
import "theme/page";

export const examples = {
	"How something went": () => badgeLine({ "badge": "fail", "variant": "danger", "text": "test/sum.test.ts#adds two numbers" }),
	"What kind of thing it is": () => badgeLine({ "badge": "decide", "variant": "brand", "text": "Is a copy kept for each person, or one for everyone? ".repeat(6) }),
	"With no variant": () => badgeLine({ "badge": "not run", "text": "test/sum.test.ts#adds none" })
};
