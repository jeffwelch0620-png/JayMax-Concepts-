// Why a store has no Toast sales to show, in words. The server gives a reason only when it is more than "not set
// up": the link to the real sales didn't answer, or this server holds only made-up sample sales (toast_sales.py).
const WHY = {
  link: "Couldn't read Toast sales just now. Try again in a few minutes.",
  sample_sales: "Real Toast sales aren't linked here yet.",
};

export const noSalesReason = part => WHY[part?.reason] || "";
export const salesLinkDown = part => part?.reason === "link";
