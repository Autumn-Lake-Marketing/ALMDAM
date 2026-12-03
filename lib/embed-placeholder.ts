/**
 * Grey "Image unavailable" PNG (383×49). Returned with 410 (or 404 when the
 * module is off) so an <img> does not show a broken icon.
 * Generated offline; the words are pixels, not a font the browser loads.
 */
const PLACEHOLDER_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAX8AAAAxCAIAAAC9Az6YAAACIklEQVR4nO3dPU4DMRSF0eyKmiWw/xpRsAl6ggb/PPs6yZFORyYz82x/EjTcPr++Afa7xZ8AeE3qA2SoD5ChPkCG+gAZ6gNkqA+QoT5AhvoAGeoDZKgPkKE+QIb6ABnd9Xl7/2gXfz3409gWjezwqnsdeDzVh1ekPiccT/XhFanPCcez4O8+57wM7PGI9Yk8/DX1gW7qU0J9oJv6lNhdn4tfPie/p+rylu+J/Kmr68FaflQ+unUPv27d161F+eiqdt3Oh7+mPuqjPkvWonx06jP7MuqzdM7qM7z9yteifHTqM/syLdFZtzPKD3DV0lbNueXhJ1/w2NFN7sN19zptdOUfHp6G+iT3Qfmc1Ud99g9KfXYspPqkJl81n8i9Thud+szW5/4stZyuyctbrjq/PlW3GBtd5O6Tm7bq8uzoJj+8Ys+rj/oMfkZ91Ed91KfpM+ozvGmrLlefXx6sPuUr0XX5urJUPdi60ZXnY8M3RzbJsZOPDOqa+hTvg3XUR332v7v6LFyJ8n2wjvqoz/53P6s+9xv9QsvLTG7Hrru3XD45hBWL9O/dW0ZXfsirZli+/Y5d98kjc+zDD+9k9TllJWaWoGV0XWNZN/muez3Zuk8emWMffngnq88pKzGzBC2j6xrLusl33evJ1n3yyBz78MM72f+0ADLUB8hQHyBDfYAM9QEy1AfIUB8gQ32ADPUBMtQHyFAfIEN9gAz1ATLUB8j4AQOzFq2eHYgEAAAAAElFTkSuQmCC";

export const EMBED_PLACEHOLDER_PNG = Buffer.from(PLACEHOLDER_PNG_BASE64, "base64");
