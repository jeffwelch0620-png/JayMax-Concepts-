import React, { useState } from "react";
import { chooseOldScreens, newScreensBuilt, newScreensOn } from "../lib/newScreens";
import { ManagerOverviewTab } from "./ManagerOverviewTab";
import { ManagerToday } from "./ManagerToday";
import { btnGhost } from "./common";

// The Managers tab: the new page when this build has the new screens and this device hasn't gone back.
// framed: inside the new menu, which is already light and has its own way back to the old screens.
export function ManagersPage({ framed, ...props }) {
  const [newLook, setNewLook] = useState(newScreensOn);
  if (framed) return <ManagerToday {...props} />;
  return <>
    {newLook ? <div className="bg-jm-bg rounded-2xl p-4 sm:p-6" data-jm-theme="light" data-jm-store={props.rid}><ManagerToday {...props} /></div> : <ManagerOverviewTab {...props} />}
    {newScreensBuilt && <button type="button" className={`${btnGhost} mt-4 min-h-[48px]`} data-testid="managers-switch" onClick={() => { chooseOldScreens(newLook); setNewLook(!newLook); }}>{newLook ? "Use the old screen" : "Use the new screen"}</button>}
  </>;
}
