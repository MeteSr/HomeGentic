/**
 * The approval card in the assistant sheet (ease-of-use step 5): the same
 * details the website's card shows (@homegentic/shared/approvalDetails).
 * Nothing changes until the user taps Approve, or says or types yes for an
 * everyday change.
 */
import React from "react";
import { Text, View } from "react-native";
import type { ApprovalDetails } from "@homegentic/shared/approvalDetails";
import { Kicker, Pill } from "./ui";
import { family, type, v3 } from "../theme";

export function ApprovalCard({
  details,
  hint,
  onApprove,
  onCancel,
}: {
  details: ApprovalDetails;
  hint: string | null;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const footnote = hint ?? (details.tapOnly ? "This change needs a tap on Approve." : "Or say or type yes or no.");
  return (
    <View accessibilityRole="summary" accessibilityLabel={`Approve this change: ${details.title}`}>
      <Kicker>NEEDS YOUR OK</Kicker>
      <Text style={{ fontFamily: family.display, fontSize: 18, lineHeight: 22, color: v3.ink, marginTop: 8 }}>
        {details.title}
      </Text>
      <Text style={[type.body, { fontSize: 13, lineHeight: 19.5, marginTop: 6 }]}>{details.note}</Text>
      <View style={{ gap: 6, marginTop: 12 }}>
        {details.fields.map((f) => (
          <View key={f.label} style={{ flexDirection: "row", gap: 10 }}>
            <Text style={[type.meta, { width: 96, fontSize: 11, lineHeight: 18 }]}>{f.label.toUpperCase()}</Text>
            <Text style={{ flex: 1, fontFamily: family.body, fontSize: 13.5, lineHeight: 19, color: v3.ink }}>
              {f.value}
            </Text>
          </View>
        ))}
      </View>
      {details.warning && (
        <View
          style={{
            backgroundColor: v3.yellowTint,
            borderWidth: 1,
            borderColor: v3.yellow,
            borderRadius: 12,
            padding: 12,
            marginTop: 12,
          }}
        >
          <Text style={{ fontFamily: family.body, fontSize: 13, lineHeight: 19, color: v3.ink }}>
            {details.warning}
          </Text>
        </View>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 9, marginTop: 16 }}>
        <Pill label="Approve" onPress={onApprove} />
        <Pill label="Cancel" variant="outline" onPress={onCancel} />
      </View>
      <Text accessibilityLiveRegion="polite" style={[type.meta, { fontSize: 11, lineHeight: 16.5, marginTop: 10 }]}>
        {footnote}
      </Text>
    </View>
  );
}
