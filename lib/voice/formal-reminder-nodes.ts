/** Coordinators see three common timelines but live reminders remain tied to
 * the checked-in service. Admin and volunteer reminder inputs are unchanged. */
export function selectFormalReminderNodes<T extends { service_type: string }>({
  coordinator, checkedIn, checkedInService, currentService, sharedNodes, existingNodes,
}: {
  coordinator: boolean;
  checkedIn: boolean;
  checkedInService: string;
  currentService: string;
  sharedNodes: T[];
  existingNodes: T[];
}): T[] {
  if (!coordinator) return existingNodes;
  if (!checkedIn || !checkedInService || currentService !== checkedInService) return [];
  return sharedNodes.filter(node => node.service_type === checkedInService);
}
