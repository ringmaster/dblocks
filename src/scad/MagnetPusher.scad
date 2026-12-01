// A tool that pushes a magnet ball down the hole in a Grid.scad bar top until
// it snaps past the lip. Print it with the handle flat on the bed and the
// plunger pointing up, so the plunger comes out round.

// Magnet ball diameter, in mm. Use the same value as in Grid.scad.
BallDiameter = 3;//[2:0.5:4]
// How much thinner the plunger is than the ball, in mm. Raise it if the plunger binds in the hole.
PlungerClearance = 0;//[0:0.05:0.5]
// Plunger length above the handle, in mm
PlungerLength = 16;//[12:1:40]
// Handle width, in mm
HandleWidth = 14;//[10:1:40]
// Handle height, in mm
HandleHeight = 8;//[5:1:30]

/* [Hidden] */
Plunger = BallDiameter - PlungerClearance;
Neck = 3;             // the plunger widens into the handle over this height
NeckWidth = 6;        // the plunger's width where it meets the handle
Chamfer = 1;          // the bevel on the handle's top and bottom edges
TipChamfer = 0.3;     // the bevel on the plunger tip, so it finds the hole

// In Grid.scad, the hole is BallDiameter + 0.2 across, and the lip under it is
// smaller than the ball. So the plunger fits the hole but stops on the lip.
// When it stops, the ball's widest part is already below the lip.
// The hole is about 9.5 mm deep, so a 16 mm plunger keeps the handle clear of the grid.
assert(PlungerLength > Neck + 10, "The plunger is too short to reach the lip.");

makePusher();


module makePusher() {
    handle();
    translate([0, 0, HandleHeight]) plunger();
}

// An octagonal knob, so the tool does not roll off the table.
module handle() {
    hull() {
        octagon(HandleWidth - 2 * Chamfer, HandleHeight);
        translate([0, 0, Chamfer]) octagon(HandleWidth, HandleHeight - 2 * Chamfer);
    }
}

// A round rod with a cone at its base for strength and a bevel at its tip.
module plunger() {
    $fn = 48;
    cylinder(d1 = NeckWidth, d2 = Plunger, h = Neck);
    cylinder(d = Plunger, h = PlungerLength - TipChamfer);
    translate([0, 0, PlungerLength - TipChamfer])
        cylinder(d1 = Plunger, d2 = Plunger - 2 * TipChamfer, h = TipChamfer);
}

// An upright octagonal prism, `across` mm between opposite flat sides.
module octagon(across, height) {
    rotate(22.5) cylinder(d = across / cos(22.5), h = height, $fn = 8);
}
