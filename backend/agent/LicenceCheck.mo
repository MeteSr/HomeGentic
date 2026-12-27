import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Nat8 "mo:core/Nat8";
import Text "mo:core/Text";

/// Licence checks (PT-2, security review 2026-12-27). A DBPR lookup proves a
/// licence exists, not that the person who typed its number holds it. Before
/// an admin verifies an agent, the agent canister makes a one-time code; the
/// admin sends it to the email or phone DBPR lists for that licence (never to
/// what the agent typed), and the agent enters it. A check is for the licence
/// number on the profile when it started, so a new number needs a new check.
module {
  public type Check = {
    licenseNumber : Text; // normalised (licenceKey)
    code : Text;
    expiresAt : Int;
    attempts : Nat;
    confirmedAt : ?Int
  };

  /// What the agent and the admin see: never the code.
  public type View = {
    licenseNumber : Text;
    expiresAt : Int;
    confirmed : Bool
  };

  public type Outcome = {
    #confirmed : Check;
    #wrong : Check; // one more wrong attempt, still open
    #used_up; // too many wrong attempts: the check ends
    #expired
  };

  /// A code lasts this long: time for a letter to arrive.
  public let TTL_NS : Int = 2_592_000_000_000_000; // 30 days
  public let MAX_ATTEMPTS : Nat = 5;
  public let CODE_LENGTH : Nat = 8;
  /// No 0/O, 1/I/L: the code may be read out over the phone.
  let ALPHABET : [Char] = [
    'A',
    'B',
    'C',
    'D',
    'E',
    'F',
    'G',
    'H',
    'J',
    'K',
    'M',
    'N',
    'P',
    'Q',
    'R',
    'S',
    'T',
    'U',
    'V',
    'W',
    'X',
    'Y',
    'Z',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9'
  ];

  /// Licence numbers are compared trimmed and upper-cased.
  public func normalise(t : Text) : Text { t.trim(#char ' ').toUpper() };

  /// An 8-character code from random bytes (Random.blob(): 32 bytes).
  public func codeFrom(entropy : Blob) : Text {
    let bytes = entropy.toArray();
    var code = "";
    var i = 0;
    while i < CODE_LENGTH and i < bytes.size() {
      code #= ALPHABET[bytes[i].toNat() % ALPHABET.size()].toText();
      i += 1
    };
    code
  };

  public func start(licenseNumber : Text, code : Text, now : Int) : Check {
    { licenseNumber = normalise(licenseNumber); code; expiresAt = now + TTL_NS; attempts = 0; confirmedAt = null }
  };

  /// The agent enters `entered`. A confirmed check stays confirmed.
  public func confirm(check : Check, entered : Text, now : Int) : Outcome {
    if check.confirmedAt != null { return #confirmed(check) };
    if now > check.expiresAt { return #expired };
    if normalise(entered) == check.code { return #confirmed({ check with confirmedAt = ?now }) };
    let attempts = check.attempts + 1;
    if attempts >= MAX_ATTEMPTS { #used_up } else { #wrong({ check with attempts }) }
  };

  /// Whether `check` confirms the licence number now on the profile.
  public func confirms(check : ?Check, licenseNumber : Text) : Bool {
    switch check {
      case ?c { c.confirmedAt != null and c.licenseNumber == normalise(licenseNumber) }
      case null { false }
    }
  };

  public func view(c : Check) : View {
    { licenseNumber = c.licenseNumber; expiresAt = c.expiresAt; confirmed = c.confirmedAt != null }
  }
}
