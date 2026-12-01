Width = 4;//[1:20]
Height = 3;//[1:20]
// Pockets for free-spinning magnet balls at the corners and where the bars meet the outer edges
Magnets = true;

/* [Magnet holes] */
// Magnet ball diameter, in mm
BallDiameter = 3;//[2:0.5:4]
// Extra room around the ball, in mm
BallClearance = 0.3;//[0.2:0.1:0.8]
// How much smaller the hole in the lip is than the ball, in mm
LipSqueeze = 0.3;//[0:0.05:0.5]

/* [Hidden] */
Square = 35;          // one grid cell
Bar = 8;              // an inner bar is 8 mm wide
GridHeight = 13.754;
GridBottom = 6.5 - GridHeight / 2;  // the grid's bottom is at -0.377
BarVertical = 11.754; // the bars are vertical this far above the grid's bottom
Skin = 0.5;           // plastic between the ball and the outer face
Floor = 0.6;          // plastic under the pocket
Lip = 0.4;            // the lip that holds a pushed-in ball, 2 layers
ChannelClearance = 0.2; // extra room in the hole the ball is pushed down

Pocket = BallDiameter + BallClearance;

// The pockets sit where an inner bar meets the outer frame, and in each outer
// corner. The bar, or the other frame at a corner, runs inward from there, so
// the pocket has plastic all around it and nothing reaches into a cell, where
// wall blocks put their plugs. A corner pocket has a skin on both outer faces,
// so its ball holds in both directions.
assert(Pocket + 1.6 <= Bar, "The ball is too large for the 8 mm bar.");
assert(Floor + Pocket + Lip < BarVertical, "The ball is too large for the bar height.");
if (Magnets) echo("After printing, push a ball down each hole in the bar tops until it snaps past the lip.");

makeGrid();


module makeGrid() {
    difference() {
        makeLoops();
        if (Magnets)
            for (place = pocketPlaces())
                translate([place[0], place[1], 0]) rotate(place[2]) magnetPocket();
    }
}

module makeLoops() {
for(i=[0:Width-1], j=[0:Height-1]) {
    translate([(35) * i, (35) * j, 0]) makeLoop(); }
}

module makeLoop() {
difference(){
    translate([17.5,17.5,6.5])
    difference(){
        cube([35,35,13.754], center=true);
        cube([27,27,13.76], center=true);
        }
        // Match Grid 3X3: the bars are vertical to 11.754 mm above the grid's
        // bottom (which is at -0.377), then slope at 45 degrees to the top.
        translate([17.5,17.5,11.377])
        linear_extrude(9, scale = 45 / 27) square(27, center = true);
}
}

// Every pocket place, as [x, y, angle]: a point on the outer face and the
// turn that points the pocket into the grid. There is one wherever an inner
// bar meets the outer frame, and one in each outer corner. The front and back
// edges place the corner pockets, as far from the side faces as from their own face.
function pocketPlaces() =
    let (Corner = Skin + Pocket / 2,
         along = concat([Corner], [for (i = [1:1:Width-1]) Square * i], [Square * Width - Corner]))
    concat(
        [for (x = along) [x, 0, 0]],
        [for (x = along) [x, Square * Height, 180]],
        [for (j = [1:1:Height-1]) [0, Square * j, -90]],
        [for (j = [1:1:Height-1]) [Square * Width, Square * j, 90]]
    );

// A pocket, drawn with the outer face at y = 0 and the inside of the grid toward +y.
// It is an upright octagon a little larger than the ball, so the ball can turn to face the
// magnet in the next grid.
//
// A hole runs from the pocket up to the bar top, so the print needs no pause.
// Where the hole meets the pocket, a thin lip makes the hole LipSqueeze smaller
// than the ball. The ball is pushed down the hole and snaps past the lip, and
// the lip then keeps it in. A block on the grid also covers the hole.
//
// Octagons render far faster than round holes, and a ball turns as freely in one.
module magnetPocket() {
    translate([0, Skin + Pocket / 2, GridBottom + Floor]) {
        octagon(Pocket, Pocket);
        translate([0, 0, Pocket - 0.01]) octagon(BallDiameter - LipSqueeze, Lip + 0.02);
        translate([0, 0, Pocket + Lip]) octagon(BallDiameter + ChannelClearance, GridHeight);
    }
}

// An upright octagonal prism, `across` mm between opposite flat sides.
module octagon(across, height) {
    rotate(22.5) cylinder(d = across / cos(22.5), h = height, $fn = 8);
}
