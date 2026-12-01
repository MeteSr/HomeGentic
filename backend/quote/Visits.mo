/// Visit times on accepted quotes: the types and the input rules. The
/// bookings themselves live in main.mo (visitBookings).

import Nat "mo:core/Nat";

module {
  public type VisitSlot = {
    startsAt: Int;
    endsAt:   Int;
  };

  public type VisitStatus = {
    #TimesOffered;       // the contractor offered times; the homeowner picks one
    #Booked;             // the homeowner picked a time
    #NewTimesRequested;  // the homeowner asked for other times
    #Cancelled;          // either side cancelled the visit
  };

  public type VisitBooking = {
    quoteId:   Text;
    requestId: Text;
    status:    VisitStatus;
    offered:   [VisitSlot];
    booked:    ?VisitSlot;
    note:      Text;     // the contractor's note, e.g. "I'll call 30 minutes ahead"
    updatedAt: Int;
  };

  public let MAX_SLOTS : Nat = 5;
  public let MAX_NOTE_CHARS : Nat = 300;
  public let MAX_LENGTH_HOURS : Nat = 12;
  public let MAX_AHEAD_DAYS : Nat = 180;
  /// Most quote ids one read looks up.
  public let MAX_LOOKUP : Nat = 100;

  let HOUR_NS : Int = 3_600_000_000_000;
  let DAY_NS : Int = 86_400_000_000_000;

  /// The first problem with an offer, as text for people, or null.
  public func validate(slots : [VisitSlot], note : Text, now : Int) : ?Text {
    if (slots.size() == 0) return ?"Offer at least one time";
    if (slots.size() > MAX_SLOTS) return ?("Offer at most " # MAX_SLOTS.toText() # " times");
    for (slot in slots.values()) {
      if (slot.startsAt <= now) return ?"Each time must be in the future";
      if (slot.endsAt <= slot.startsAt) return ?"Each time must end after it starts";
      if (slot.endsAt - slot.startsAt > MAX_LENGTH_HOURS * HOUR_NS)
        return ?("A visit can be at most " # MAX_LENGTH_HOURS.toText() # " hours");
      if (slot.startsAt - now > MAX_AHEAD_DAYS * DAY_NS)
        return ?("Offer times within the next " # MAX_AHEAD_DAYS.toText() # " days");
    };
    if (note.size() > MAX_NOTE_CHARS) return ?("Keep the note under " # MAX_NOTE_CHARS.toText() # " characters");
    null
  };
};
